{{/* Prefix for chart-owned objects that are not addressed by the app. The
     Services and workloads db, web, control and queue keep their Compose names
     instead, because the app hardcodes them. */}}
{{- define "oldmodels.fullname" -}}
{{- default .Release.Name .Values.fullnameOverride | trunc 40 | trimSuffix "-" -}}
{{- end -}}

{{- define "oldmodels.labels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{/* Selector labels for one component: (dict "root" $ "component" "web") */}}
{{- define "oldmodels.selector" -}}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/* <registry>/<name>:<tag>: (dict "root" $ "name" "app") */}}
{{- define "oldmodels.image" -}}
{{ printf "%s/%s:%s" .root.Values.image.registry .name .root.Values.image.tag }}
{{- end -}}

{{/* Placement shared by every pod and every worker template. */}}
{{- define "oldmodels.placement" -}}
{{- with .Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/* Server-side models this chart can run, mirroring
     services/k8s/control/registry.py (model -> template) and
     services/k8s/control/docker-workers.json (image, gpu, memoryGiB,
     modelsRoot, mounts, env). `command` repeats each image's ENTRYPOINT
     (deploy/docker/worker-*.Dockerfile), because the Kubernetes backend refuses
     a template without one. Requests and scratch sizes are chart choices, sized
     for a node with one 8 GiB card. */}}
{{- define "oldmodels.catalog" -}}
models:
  sd-1-4: sd14
  stylegan: stylegan
  vqgan-clip: vqgan
  dalle-mini: mini
  dcgan: cpu-torch310
  pix2pix: cpu-torch310
  biggan: cpu-torch311
  aligndraw: museum
  attngan-coco: museum
  controlnet: controlnet
  sdxl: sdxl
  efros-leung: numpy-cpu
  image-quilting: numpy-cpu
  original-vae: numpy-cpu
# Models whose prompt the control image cannot tokenize, with the image that can.
validators:
  vqgan-clip: {image: worker-vqgan, needsModels: false}
  dalle-mini: {image: worker-mini, needsModels: true}
  sdxl: {image: worker-sdxl, needsModels: true}
# Models with a resident (warm) mode in services/k8s/worker/entry.py.
resident: [sd-1-4]
templates:
  sd14:
    gpu: true
    memoryGiB: 16
    requests: {cpu: "1", memory: 8Gi}
    scratchSize: 8Gi
    modelsRoot: /opt/archive
    command: [python, /app/services/k8s/worker/entry.py]
  stylegan:
    gpu: true
    memoryGiB: 16
    requests: {cpu: "1", memory: 4Gi}
    scratchSize: 4Gi
    command: [/usr/bin/python3, /app/services/k8s/worker/entry.py]
  vqgan:
    gpu: true
    memoryGiB: 12
    requests: {cpu: "1", memory: 4Gi}
    scratchSize: 4Gi
    command: [python, /app/services/k8s/worker/entry.py]
    mounts:
      /opt/vqgan/checkpoints: vqgan/checkpoints
      /opt/vqgan/clip_weights: vqgan/clip_weights
    env:
      OLD_MODELS_RUNTIME_ID: vqgan-clip-torch111-ampere-v1
  mini:
    gpu: true
    memoryGiB: 16
    requests: {cpu: "1", memory: 6Gi}
    scratchSize: 4Gi
    command: [python, /app/services/k8s/worker/entry.py]
    env:
      OLD_MODELS_RUNTIME_ID: dalle-mini-jax0430-ampere-fp32-v1
  cpu-torch310:
    gpu: false
    memoryGiB: 3
    requests: {cpu: 500m, memory: 512Mi}
    scratchSize: 2Gi
    command: [python, /app/services/k8s/worker/entry.py]
  cpu-torch311:
    gpu: false
    memoryGiB: 4
    requests: {cpu: 500m, memory: 1Gi}
    scratchSize: 2Gi
    command: [python, /app/services/k8s/worker/entry.py]
  # aligndraw and attngan-coco: two small CPU models in one image.
  museum:
    gpu: false
    memoryGiB: 8
    requests: {cpu: 500m, memory: 1Gi}
    scratchSize: 2Gi
    command: [python, /app/services/k8s/worker/entry.py]
  # Both texture algorithms and the original VAE: numpy and Pillow only. The
  # same three also run in the browser; this is their server-side form.
  numpy-cpu:
    gpu: false
    memoryGiB: 2
    requests: {cpu: 500m, memory: 256Mi}
    scratchSize: 1Gi
    command: [python, /app/services/k8s/worker/entry.py]
  # SD 1.5 plus a ControlNet, fp16: about 3 GiB of VRAM.
  controlnet:
    gpu: true
    memoryGiB: 16
    requests: {cpu: "1", memory: 6Gi}
    scratchSize: 4Gi
    command: [python, /app/services/k8s/worker/entry.py]
  # Runs only with experimentalGpu: [sdxl], its pinned GPU being an L4.
  sdxl:
    gpu: true
    memoryGiB: 32
    requests: {cpu: "1", memory: 8Gi}
    scratchSize: 8Gi
    command: [python, /app/services/k8s/worker/entry.py]
{{- end -}}

{{/* Enabled image models, sorted, comma-separated: what Compose puts in
     OLD_MODELS_ENABLED_MODELS (','.join(sorted(images))). */}}
{{- define "oldmodels.enabledModels" -}}
{{- $enabled := list -}}
{{- range $model, $on := .Values.enabledModels }}{{ if $on }}{{ $enabled = append $enabled $model }}{{ end }}{{ end -}}
{{- join "," $enabled -}}
{{- end -}}

{{/* Worker templates the enabled models need, sorted, comma-separated. */}}
{{- define "oldmodels.workerTemplates" -}}
{{- $catalog := include "oldmodels.catalog" . | fromYaml -}}
{{- $names := list -}}
{{- range $model, $on := .Values.enabledModels }}{{ if and $on (hasKey $catalog.models $model) }}{{ $names = append $names (index $catalog.models $model) }}{{ end }}{{ end -}}
{{- $names | uniq | sortAlpha | join "," -}}
{{- end -}}

{{/* Written by the fetch Job at the models volume root once MusicVAE is
     verified; web waits for it. Outside the directory web serves. */}}
{{- define "oldmodels.musicvaeMarker" -}}.musicvae-verified{{- end -}}

{{/* Enabled media models, sorted: OLD_MODELS_MEDIA_MODELS. */}}
{{- define "oldmodels.mediaModels" -}}
{{- $enabled := list -}}
{{- range $model, $on := .Values.media }}{{ if $on }}{{ $enabled = append $enabled $model }}{{ end }}{{ end -}}
{{- join "," $enabled -}}
{{- end -}}

{{/* Enabled models that need a prompt validator pod, comma-separated. */}}
{{- define "oldmodels.validatorModels" -}}
{{- $catalog := include "oldmodels.catalog" . | fromYaml -}}
{{- $models := list -}}
{{- range $model, $on := .Values.enabledModels }}{{ if and $on (hasKey $catalog.validators $model) }}{{ $models = append $models $model }}{{ end }}{{ end -}}
{{- join "," $models -}}
{{- end -}}

{{/* What the control service calls to tokenize, as a JSON object keyed by model. */}}
{{- define "oldmodels.promptValidators" -}}
{{- $out := dict -}}
{{- range (splitList "," (include "oldmodels.validatorModels" .)) }}
{{- if . }}{{ $_ := set $out . (printf "http://%s:%v/validate" (include "oldmodels.validatorName" (dict "root" $ "model" .)) ($.Values.validate.port | int)) }}{{ end }}
{{- end -}}
{{- toJson $out -}}
{{- end -}}

{{/* Provider image identity for receipts, in the shape the verifiers accept
     (^im-[A-Za-z0-9_-]{1,200}$): image.identity when given, otherwise a hash
     of the image reference, which is only as specific as the tag. */}}
{{- define "oldmodels.imageIdentity" -}}
{{- if .Values.image.identity }}{{ .Values.image.identity }}
{{- else }}im-{{ printf "%s/worker:%s" .Values.image.registry .Values.image.tag | sha256sum | trunc 32 }}{{ end -}}
{{- end -}}

{{/* Fail early and loudly rather than installing something that cannot work. */}}
{{- define "oldmodels.validate" -}}
{{- $catalog := include "oldmodels.catalog" . | fromYaml -}}
{{- if not .Values.image.registry }}{{ fail "image.registry is required: set it to the registry and path the images were pushed to, for example registry.example.com/oldmodels-local" }}{{ end -}}
{{- if not .Values.image.tag }}{{ fail "image.tag is required: pass --set image.tag=<tag> (tags are immutable)" }}{{ end -}}
{{- if not (regexMatch "^http://(127\\.0\\.0\\.1|localhost|\\[::1\\])(:[0-9]{1,5})?$" .Values.origin) }}{{ fail "origin must be a loopback http origin such as http://127.0.0.1:4338: single-user mode refuses anything else" }}{{ end -}}
{{- if not (include "oldmodels.enabledModels" .) }}{{ fail "enabledModels selects nothing: enable at least one server-side model" }}{{ end -}}
{{- range $model, $on := .Values.enabledModels }}
{{- if and $on (not (hasKey $catalog.models $model)) }}{{ fail (printf "enabledModels.%s has no Kubernetes worker template in this chart" $model) }}{{ end -}}
{{- if and $on (index $catalog.templates (index $catalog.models $model)).gpu (not $.Values.expectedGpu) }}{{ fail (printf "expectedGpu is required: %s runs on the GPU and the catalog refuses an undeclared one" $model) }}{{ end -}}
{{- end -}}
{{- range $model := .Values.experimentalGpu }}
{{- if not (has $model (list "sdxl" "dalle-mega" "laion400m" "disco-diffusion")) }}{{ fail (printf "experimentalGpu: %s has no experimental GPU port" $model) }}{{ end -}}
{{- if not (index $.Values.enabledModels $model) }}{{ fail (printf "experimentalGpu: %s is not in enabledModels" $model) }}{{ end -}}
{{- end -}}
{{- range $model, $on := .Values.media }}
{{- if and $on (ne $model "musicvae") }}{{ fail (printf "media.%s needs a media sidecar, which this chart does not run" $model) }}{{ end -}}
{{- end -}}
{{- if .Values.warm.enabled }}
{{- range $model, $on := .Values.warm.models }}
{{- if and $on (not (has $model $catalog.resident)) }}{{ fail (printf "warm.models.%s: only %s have a resident mode" $model (join ", " $catalog.resident)) }}{{ end -}}
{{- end -}}
{{- end -}}
{{/* The worker Job TTL also ages out warm handoff records (backend.py
     HANDOFF_TTL_SECONDS), so it must outlast the longest attempt deadline the
     control service accepts (registry.py MAX_DEADLINE_SECONDS = 450) plus a
     minute. tests/test_k8s_chart.py reads that constant. */}}
{{- if lt (.Values.dispatch.workerJobTtlSeconds | int) 510 }}{{ fail "dispatch.workerJobTtlSeconds must be at least 510: the longest attempt deadline (450 s) plus a minute" }}{{ end -}}
{{- if lt (.Values.results.ttlHours | int) 1 }}{{ fail "results.ttlHours must be at least 1" }}{{ end -}}
{{- range $rule := list "apiServer" "dns" }}
{{- if not (index $.Values.security $rule).ports }}{{ fail (printf "security.%s.ports must not be empty: an empty list would allow every port" $rule) }}{{ end -}}
{{- end -}}
{{- range (splitList "," (include "oldmodels.validatorModels" .)) }}
{{- if and . (not (hasKey $.Values.validate.resources .)) }}{{ fail (printf "validate.resources.%s is required" .) }}{{ end -}}
{{- end -}}
{{- end -}}

{{/* A root init container that hands a volume to the workload's user, as
     Compose's `prepare` service does. Baseline Pod Security allows root and
     these default capabilities; hostpath volumes ignore fsGroup.
     (dict "root" $ "image" "<ref>" "script" "..." "mounts" (list ...)) */}}
{{- define "oldmodels.prepareContainer" -}}
- name: prepare
  image: {{ .image }}
  imagePullPolicy: {{ .root.Values.image.pullPolicy }}
  command: ["sh", "-ec", {{ .script | quote }}]
  securityContext:
    runAsUser: 0
    runAsGroup: 0
    runAsNonRoot: false
    allowPrivilegeEscalation: false
    readOnlyRootFilesystem: true
    capabilities: {drop: ["ALL"], add: ["CHOWN", "DAC_OVERRIDE", "FOWNER"]}
  resources: {{- toYaml .root.Values.prepare.resources | nindent 4 }}
  volumeMounts: {{- toYaml .mounts | nindent 4 }}
{{- end -}}

{{/* The pod-level security context shared by the non-root workloads. */}}
{{- define "oldmodels.podSecurity" -}}
securityContext:
  runAsNonRoot: true
  runAsUser: {{ .uid }}
  runAsGroup: {{ .uid }}
  fsGroup: {{ .uid }}
  seccompProfile: {type: RuntimeDefault}
{{- end -}}

{{- define "oldmodels.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: {drop: ["ALL"]}
{{- end -}}

{{- define "oldmodels.secretEnv" -}}
- name: {{ .key }}
  valueFrom: {secretKeyRef: {name: {{ include "oldmodels.fullname" .root }}-secrets, key: {{ .key }}}}
{{- end -}}

{{/* The environment local_compose.stack() gives web and queue, from
     tools/local/native.py local_env() plus the Compose overrides. One copy, so
     the two cannot drift. */}}
{{- define "oldmodels.localEnv" -}}
- {name: LOCAL_SINGLE_USER, value: "1"}
- {name: NEXT_TELEMETRY_DISABLED, value: "1"}
- {name: OLD_MODELS_MEDIA_ENABLED, value: "1"}
- {name: OLD_MODELS_MEDIA_EXCHANGE, value: /exchange}
- {name: OLD_MODELS_MEDIA_MODELS, value: {{ include "oldmodels.mediaModels" . | quote }}}
- {name: OLD_MODELS_MEDIA_PROVIDER, value: local}
- {name: OLD_MODELS_MEDIA_ROOT, value: /models/media}
- {name: OLD_MODELS_MEDIA_STORAGE, value: /private}
- {name: OLD_MODELS_ORIGIN, value: {{ .Values.origin | quote }}}
- {name: OLD_MODELS_PROVIDER_BILLING, value: none}
- {name: OLD_MODELS_RUNTIME_PROFILE, value: kubernetes-ampere}
- {name: OLD_MODELS_UNMETERED, value: "1"}
{{ include "oldmodels.secretEnv" (dict "root" . "key" "OLD_MODELS_DATABASE_URL") }}
{{ include "oldmodels.secretEnv" (dict "root" . "key" "OLD_MODELS_DISPATCH_SECRET") }}
{{- end -}}

{{/* Schema migrations before the workload starts, as Compose's `migrate`
     service does. Idempotent and advisory-locked, so web and queue can both
     run it. */}}
{{- define "oldmodels.migrateContainer" -}}
- name: migrate
  image: {{ include "oldmodels.image" (dict "root" . "name" "app") }}
  imagePullPolicy: {{ .Values.image.pullPolicy }}
  command: ["node", "tools/operations/migrate.mjs"]
  {{- include "oldmodels.containerSecurity" . | nindent 2 }}
  env:
    {{- include "oldmodels.secretEnv" (dict "root" . "key" "OLD_MODELS_DATABASE_URL") | nindent 4 }}
  resources: {{- toYaml .Values.web.migrateResources | nindent 4 }}
  volumeMounts:
    - {name: tmp, mountPath: /tmp}
{{- end -}}

{{/* One egress rule from a {ports, cidrs} value (security.dns,
     security.apiServer). No cidrs means any destination on those ports. */}}
{{- define "oldmodels.egressRule" -}}
- ports: {{- toYaml .ports | nindent 4 }}
{{- with .cidrs }}
  to:
    {{- range . }}
    - ipBlock: {cidr: {{ . | quote }}}
    {{- end }}
{{- end }}
{{- end -}}

{{/* The name a model's validator Service and Deployment share. */}}
{{- define "oldmodels.validatorName" -}}
{{ include "oldmodels.fullname" .root }}-validate-{{ .model }}
{{- end -}}
