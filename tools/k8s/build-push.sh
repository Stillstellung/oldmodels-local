#!/usr/bin/env bash
# Build the Old Models Local images and push them to a registry for Kubernetes.
#
#   REGISTRY=registry.example.com/oldmodels-local TAG=v1 tools/k8s/build-push.sh [model-id ...]
#
# TAG       required, the tag pushed for every image.
# REGISTRY  required, the registry and path to push to. The chart's
#           image.registry takes the same value. A localhost or 127.0.0.1
#           registry is reached over http, any other over https.
# SKIP      image names to leave out, separated by spaces or commas (SKIP=control).
# ONLY      build only these image names (ONLY=control), after SKIP is applied.
# FORCE     set to 1 to overwrite a tag that already exists in the registry.
#
# Worker templates come from the repository's own templates_for(), so the set
# matches what ./oldmodels install --docker builds for the same model ids.
# Order: worker templates, then app, then fetch, then control last. Each image
# is built with the same command as tools/local/local_compose.py and keeps its
# oldmodels/<name>:local tag, since some Dockerfiles build FROM those tags.
set -euo pipefail

: "${TAG:?Set TAG, for example TAG=v1}"
: "${REGISTRY:?Set REGISTRY, for example REGISTRY=registry.example.com/oldmodels-local}"
SKIP=${SKIP:-}
ONLY=${ONLY:-}
MIN_FREE_GIB=30

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"

models=("$@")
if (( ${#models[@]} == 0 )); then
  models=(sd-1-4 stylegan vqgan-clip dalle-mini dcgan pix2pix biggan aligndraw attngan-coco controlnet sdxl
          efros-leung image-quilting original-vae)
fi

templates=$(python3 -c '
import sys
sys.path.insert(0, "tools/local")
from assets import IMAGES, MEDIA
from local_compose import templates_for
models = set(sys.argv[1:])
unknown = models - IMAGES - MEDIA
if unknown:
    sys.exit("Unknown models: " + ", ".join(sorted(unknown)))
print(" ".join(templates_for(models)))
' "${models[@]}")

listed() { # listed <name> <list>: is name in a space- or comma-separated list?
  [[ " ${2//,/ } " == *" $1 "* ]]
}

names=()
for t in $templates app fetch control; do
  name=$t
  case $t in app|fetch|control) ;; *) name=worker-$t ;; esac
  listed "$name" "$SKIP" && continue
  [[ -n $ONLY ]] && ! listed "$name" "$ONLY" && continue
  [[ -f deploy/docker/$name.Dockerfile ]] || { echo "No build recipe: deploy/docker/$name.Dockerfile" >&2; exit 2; }
  names+=("$name")
done
(( ${#names[@]} )) || { echo "Nothing to build." >&2; exit 2; }

echo "Models:   ${models[*]}"
echo "Images:   ${names[*]}"
echo "Registry: $REGISTRY  Tag: $TAG"

# The chart pulls with IfNotPresent, so a tag must never move: a node that has
# the old image keeps running it, and receipts derive the image identity from
# the tag. Refuse an existing tag before building anything, unless FORCE=1.
registry_host=${REGISTRY%%/*}
registry_path=${REGISTRY#*/}
scheme=https
[[ $registry_host == localhost:* || $registry_host == 127.0.0.1:* ]] && scheme=http
accept='application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'
existing=()
for name in "${names[@]}"; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -I -H "Accept: $accept" \
    "$scheme://$registry_host/v2/$registry_path/$name/manifests/$TAG" || true)
  case $code in
    200) existing+=("$name") ;;
    404) ;;
    000) echo "Registry $registry_host is not reachable over $scheme." >&2; exit 2 ;;
    *) echo "Cannot check $REGISTRY/$name:$TAG (HTTP $code); continuing without the tag check." >&2 ;;
  esac
done
if (( ${#existing[@]} )) && [[ ${FORCE:-} != 1 ]]; then
  echo "Tag $TAG already exists for: ${existing[*]}. Use a new TAG, or FORCE=1 to overwrite." >&2
  exit 4
fi

results=()
failed=()
pushed=0
start=$SECONDS
summary() {
  local status=$?
  rm -f "${pushlog:-}"
  echo
  printf '%-22s %-62s %s\n' NAME REFERENCE DIGEST
  local row
  for row in ${results[@]+"${results[@]}"}; do
    printf '%-22s %-62s %s\n' $row
  done
  echo "Pushed $pushed of ${#names[@]} images in $(( (SECONDS - start) / 60 ))m$(( (SECONDS - start) % 60 ))s; exit $status."
}
trap summary EXIT

disk_gate() {
  local free
  free=$(df -BG --output=avail / | tail -n 1 | tr -dc '0-9')
  if (( free < MIN_FREE_GIB )); then
    echo "Disk gate: only ${free} GiB free on /, need at least ${MIN_FREE_GIB} GiB before building $1. Free space and rerun." >&2
    exit 3
  fi
  echo "Disk gate: ${free} GiB free on /."
}

# A failed image does not stop the run: the rest still build and push, and the
# script exits 1 at the end. The disk gate is the exception and exits 3 at once.
pushlog=$(mktemp)
for name in "${names[@]}"; do
  ref=$REGISTRY/$name:$TAG
  disk_gate "$name"
  base=$(sed -nE 's#^FROM[[:space:]]+oldmodels/([^:[:space:]]+):local.*#\1#p' "deploy/docker/$name.Dockerfile" | head -n 1)
  if [[ -n $base ]] && listed "$base" "${failed[*]-}"; then
    echo "==> SKIPPED $name: it builds FROM oldmodels/$base:local, which failed in this run." >&2
    failed+=("$name"); results+=("$name $ref SKIPPED"); continue
  fi
  echo "==> [$(date +%T)] docker build $name"
  if ! docker build -f "deploy/docker/$name.Dockerfile" -t "oldmodels/$name:local" .; then
    echo "==> FAILED docker build $name" >&2
    failed+=("$name"); results+=("$name $ref BUILD-FAILED"); continue
  fi
  docker tag "oldmodels/$name:local" "$ref"
  echo "==> [$(date +%T)] docker push $ref"
  if ! docker push "$ref" | tee "$pushlog"; then
    echo "==> FAILED docker push $ref" >&2
    failed+=("$name"); results+=("$name $ref PUSH-FAILED"); continue
  fi
  digest=$(grep -oE 'digest: sha256:[0-9a-f]{64}' "$pushlog" | tail -n 1 | cut -d' ' -f2 || true)
  if [[ -z $digest ]]; then
    digest=$(docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref" |
      grep -m1 "^$REGISTRY/$name@" | cut -d@ -f2 || true)
  fi
  results+=("$name $ref ${digest:-unknown}")
  pushed=$((pushed + 1))
done
if (( ${#failed[@]} )); then
  echo "Failed: ${failed[*]}" >&2
  exit 1
fi
