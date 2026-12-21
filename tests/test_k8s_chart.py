"""Render the Kubernetes chart and hold it to the Docker Compose stack it ports.

Needs helm on PATH and PyYAML; skipped without either. No cluster, daemon, GPU
or network.

    python3 -B -m unittest tests/test_k8s_chart.py -v
"""
import ast
import base64
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import unittest
from urllib.parse import urlsplit

try:
    import yaml
except ImportError:  # pragma: no cover - depends on the machine
    yaml = None

ROOT = Path(__file__).resolve().parents[1]
CHART = ROOT / 'deploy/helm/oldmodels-local'
VALUES = CHART / 'values-example.yaml'
CONTROL = ROOT / 'services/k8s/control'
sys.path.insert(0, str(CONTROL))
sys.path.insert(0, str(ROOT / 'tools/local'))
import registry  # noqa: E402
from assets import files_for  # noqa: E402
from local_compose import stack  # noqa: E402

SECRET = 'oldmodels-secrets'
MODELS_CLAIM = 'oldmodels-models'
RESULTS_CLAIM = 'oldmodels-results'
MUSICVAE_DIR = '/app/public/audio/checkpoints/mel_2bar_small'
#: Capabilities Pod Security "baseline" lets a container add.
BASELINE_CAPS = {'AUDIT_WRITE', 'CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'KILL', 'MKNOD',
                 'NET_BIND_SERVICE', 'SETFCAP', 'SETGID', 'SETPCAP', 'SETUID', 'SYS_CHROOT'}
#: The memory budget docs/old-models-local.md gives for a namespace quota.
BUDGET_REQUESTS_MEMORY = 15 * 2**30
BUDGET_LIMITS_MEMORY = 96 * 2**30

#: Where the rendered web and queue environments may legitimately differ from
#: local_compose.stack(). Every other key must be present with the same value.
ALLOWED_DIFFERENCES = {
    # Generated once into the chart's Secret (Compose reads <home>/local.json),
    # so the manifest carries a secretKeyRef instead of the value.
    'OLD_MODELS_SESSION_SECRET': 'secret',
    'OLD_MODELS_DISPATCH_SECRET': 'secret',
    'OLD_MODELS_MODAL_SERVICE_TOKEN': 'secret',
    # Embeds the generated database password, so it lives in the Secret too.
    # Its host, user and database are checked separately against Compose's.
    'OLD_MODELS_DATABASE_URL': 'secret',
}


def render(*extra, values=True, check=True):
    """values=True renders with VALUES, values=None with the chart defaults."""
    command = ['helm', 'template', 'oldmodels', str(CHART), '-n', 'oldmodels']
    if values:
        command += ['-f', str(VALUES if values is True else values)]
    result = subprocess.run([*command, *extra], capture_output=True, text=True)
    if check and result.returncode:
        raise AssertionError(result.stderr)
    return result


def documents(*extra, **options):
    return [doc for doc in yaml.safe_load_all(render(*extra, **options).stdout) if doc]


def index(docs):
    by_kind = {}
    for doc in docs:
        by_kind.setdefault(doc['kind'], {})[doc['metadata']['name']] = doc
    return by_kind


def env_of(container):
    """name -> literal value, or ('secret', key) / ('field', path) for references."""
    out = {}
    for entry in container.get('env', []):
        source = entry.get('valueFrom')
        if source is None:
            out[entry['name']] = entry['value']
        elif 'secretKeyRef' in source:
            ref = source['secretKeyRef']
            out[entry['name']] = ('secret', ref['name'], ref['key'])
        else:
            out[entry['name']] = ('field', source['fieldRef']['fieldPath'])
    return out


def entrypoint(template):
    text = (ROOT / f'deploy/docker/worker-{template}.Dockerfile').read_text()
    return json.loads(re.findall(r'^ENTRYPOINT\s+(\[.*\])\s*$', text, re.M)[-1])


def in_process_tokenizer():
    tree = ast.parse((CONTROL / 'app.py').read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, 'id', '') == 'IN_PROCESS_TOKENIZER' for t in node.targets):
            return set(ast.literal_eval(node.value))
    raise AssertionError('IN_PROCESS_TOKENIZER not found in app.py')


def longest_deadline():
    """The longest attempt deadline validation.validate_spawn accepts: the
    global cap, or a model's own deadline if one were ever larger."""
    return max(registry.MAX_DEADLINE_SECONDS, *(s.deadline_seconds for s in registry.SPECS.values()))


def quantity(value):
    """Kubernetes memory quantity to bytes (the forms this chart uses)."""
    units = {'Ki': 2**10, 'Mi': 2**20, 'Gi': 2**30, 'K': 10**3, 'M': 10**6, 'G': 10**9}
    match = re.fullmatch(r'(\d+(?:\.\d+)?)([KMG]i?)?', str(value))
    return int(float(match.group(1)) * units.get(match.group(2) or '', 1))


def pod_memory(spec, bound):
    """Effective pod memory for quota: max(any init container, sum of containers)."""
    def of(container):
        return quantity(container['resources'][bound]['memory'])
    return max([of(c) for c in spec.get('initContainers', [])] + [sum(of(c) for c in spec['containers'])])


def claim_mounts(spec, container, claim):
    """(mountPath, subPath) for each mount of a volume backed by `claim`."""
    names = {v['name'] for v in spec.get('volumes', [])
             if v.get('persistentVolumeClaim', {}).get('claimName') == claim}
    return [(m['mountPath'], m.get('subPath', '')) for m in container.get('volumeMounts', []) if m['name'] in names]


def seen_at(mounts, relative):
    """Every path inside the container where a volume-relative path appears."""
    out = []
    for mount_path, sub in mounts:
        sub = sub.rstrip('/')
        if not sub:
            out.append(mount_path.rstrip('/') + '/' + relative)
        elif relative.startswith(sub + '/'):
            out.append(mount_path.rstrip('/') + relative[len(sub):])
    return out


def written_to(mounts, path):
    """The volume-relative path a write to `path` lands on, or None if it is not
    on the volume (longest mount prefix wins, as in the kernel)."""
    best = max((m for m in mounts if path.startswith(m[0].rstrip('/') + '/')),
               key=lambda m: len(m[0]), default=None)
    if best is None:
        return None
    rest = path[len(best[0].rstrip('/')) + 1:]
    return best[1].rstrip('/') + '/' + rest if best[1] else rest


def git_tracked(path):
    if not shutil.which('git'):
        return None
    result = subprocess.run(['git', 'ls-files', '--error-unmatch', path], cwd=ROOT, capture_output=True)
    return result.returncode == 0


@unittest.skipUnless(shutil.which('helm') and yaml, 'needs helm on PATH and PyYAML')
class ChartMatchesCompose(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.values = yaml.safe_load(VALUES.read_text())
        cls.registry = cls.values['image']['registry']
        cls.enabled = {m for m, on in cls.values['enabledModels'].items() if on}
        cls.media = {m for m, on in cls.values.get('media', {}).items() if on}
        cls.by_kind = index(documents('--set', 'image.tag=test'))
        cls.workers = json.loads(cls.by_kind['ConfigMap']['oldmodels-workers']['data']['workers.json'])
        keys = {k: 'compose-' + k for k in ('session', 'database', 'service', 'dispatch')}
        port = urlsplit(cls.values['origin']).port
        cls.compose = stack(Path('/local/oldmodels'), cls.enabled | cls.media, port, keys,
                            cls.values['expectedGpu'])['services']
        # local_compose.docker() adds this after stack(), for --experimental-gpu.
        if cls.values.get('experimentalGpu'):
            for service in ('web', 'control'):
                cls.compose[service]['environment']['OLD_MODELS_EXPERIMENTAL_GPU_MODELS'] = \
                    ','.join(sorted(cls.values['experimentalGpu']))
        cls.keys = keys

    def get(self, kind, name):
        self.assertIn(name, self.by_kind.get(kind, {}), f'{kind}/{name} not rendered')
        return self.by_kind[kind][name]

    def pod(self, kind, name):
        spec = self.get(kind, name)['spec']
        if kind == 'CronJob':
            spec = spec['jobTemplate']['spec']
        return spec['template']['spec']

    def container(self, kind, name, container, init=False):
        spec = self.pod(kind, name)
        return next(c for c in spec['initContainers' if init else 'containers'] if c['name'] == container)

    def fetch_job(self):
        [(name, _)] = self.by_kind['Job'].items()
        return name, self.pod('Job', name)

    def secret(self):
        data = self.get('Secret', SECRET)['data']
        return {k: base64.b64decode(v).decode() for k, v in data.items()}

    def pod_specs(self):
        for kind in ('Deployment', 'StatefulSet', 'Job', 'DaemonSet', 'CronJob'):
            for name in self.by_kind.get(kind, {}):
                yield kind, name, self.pod(kind, name)

    # 1 ----------------------------------------------------------------------
    def test_worker_templates_cover_enabled_models_like_docker(self):
        workers = self.workers
        docker = json.loads((CONTROL / 'docker-workers.json').read_text())
        claims = set(self.by_kind['PersistentVolumeClaim'])
        expected = {registry.SPECS[m].template for m in self.enabled}
        self.assertEqual(set(workers), expected, 'one template per enabled model family, no extras')
        for model in self.enabled:
            template = workers[registry.SPECS[model].template]
            for key in ('command', 'resultsClaim', 'modelsClaim', 'nodeSelector'):
                self.assertTrue(template.get(key), f'{model}: {key} missing')
            self.assertEqual(template['nodeSelector'], self.values['nodeSelector'])
        for name, template in workers.items():
            with self.subTest(template=name):
                reference = docker[name]
                self.assertNotIn('runtimeClassName', template)
                self.assertEqual(template['image'], f'{self.registry}/worker-{name}:test')
                self.assertEqual(template['command'], entrypoint(name), 'command must repeat the ENTRYPOINT')
                self.assertEqual(template['gpu'], reference['gpu'])
                self.assertEqual(template['limits'], {'cpu': '2', 'memory': f"{reference['memoryGiB']}Gi"})
                self.assertEqual(set(template['requests']), {'cpu', 'memory'})
                self.assertEqual(template.get('modelsRoot', '/opt/models'), reference.get('modelsRoot', '/opt/models'))
                self.assertEqual({e['name']: e['value'] for e in template.get('env', [])}, reference.get('env', {}))
                mounts = {m['mountPath']: m['subPath'] for m in template.get('extraMounts', [])}
                self.assertEqual(mounts, reference.get('mounts', {}))
                for mount in template.get('extraMounts', []):
                    self.assertEqual((mount['name'], mount['readOnly']), ('models', True))
                self.assertIn(template['resultsClaim'], claims)
                self.assertIn(template['modelsClaim'], claims)
                self.assertEqual(template['pullPolicy'], 'IfNotPresent')
        for model in self.enabled:
            env = {e['name']: e['value'] for e in workers[registry.SPECS[model].template].get('env', [])}
            if 'OLD_MODELS_RUNTIME_ID' in env:
                self.assertEqual(env['OLD_MODELS_RUNTIME_ID'], registry.SPECS[model].runtime_for('kubernetes-ampere'))
        # Warm mode for Stable Diffusion only, with the resident entry point.
        self.assertEqual([n for n, t in workers.items() if t.get('warm')], ['sd14'])
        self.assertEqual(workers['sd14']['warmCommand'], ['python', '/app/services/k8s/worker/warm.py'])

    # 2 ----------------------------------------------------------------------
    def assert_env_parity(self, rendered, compose):
        self.assertEqual(set(rendered), set(compose), 'same variable names as Compose')
        for name, value in compose.items():
            with self.subTest(variable=name):
                if name in ALLOWED_DIFFERENCES:
                    self.assertEqual(rendered[name], ('secret', SECRET, name))
                else:
                    self.assertEqual(rendered[name], value)

    def test_web_env_matches_compose(self):
        self.assert_env_parity(env_of(self.container('Deployment', 'web', 'web')),
                               self.compose['web']['environment'])

    def test_queue_env_matches_compose(self):
        self.assert_env_parity(env_of(self.container('Deployment', 'queue', 'queue')),
                               self.compose['queue']['environment'])

    # 3 ----------------------------------------------------------------------
    def test_origin_control_url_and_database_host(self):
        env = env_of(self.container('Deployment', 'web', 'web'))
        self.assertEqual(env['OLD_MODELS_ORIGIN'], 'http://127.0.0.1:4338')
        self.assertEqual(env['OLD_MODELS_MODAL_SERVICE_URL'], 'http://control:8443/')
        secret = self.secret()
        url = urlsplit(secret['OLD_MODELS_DATABASE_URL'])
        self.assertEqual((url.scheme, url.hostname, url.username, url.path),
                         ('postgresql', 'db', 'oldmodels', '/oldmodels'))
        self.assertEqual(url.password, secret['POSTGRES_PASSWORD'])
        # The same URL Compose builds, password aside.
        compose_url = self.compose['web']['environment']['OLD_MODELS_DATABASE_URL']
        self.assertEqual(secret['OLD_MODELS_DATABASE_URL'].replace(secret['POSTGRES_PASSWORD'], 'PW'),
                         compose_url.replace(self.keys['database'], 'PW'))
        for key in ('OLD_MODELS_SESSION_SECRET', 'OLD_MODELS_DISPATCH_SECRET',
                    'OLD_MODELS_MODAL_SERVICE_TOKEN', 'OLD_MODELS_WORKER_TOKEN'):
            self.assertGreaterEqual(len(secret[key]), 32, key)

    def test_fixed_service_names_and_ports(self):
        workloads = {'db': ('StatefulSet', 'postgres'), 'web': ('Deployment', 'web'),
                     'control': ('Deployment', 'control')}
        for name, port in (('db', 5432), ('web', 3000), ('control', 8443)):
            with self.subTest(service=name):
                service = self.get('Service', name)
                [entry] = service['spec']['ports']
                self.assertEqual(entry['port'], port)
                kind, container = workloads[name]
                target = entry['targetPort']
                ports = {p['name']: p['containerPort'] for p in self.container(kind, name, container)['ports']}
                self.assertEqual(ports.get(target, target), port)
                labels = self.get(kind, name)['spec']['template']['metadata']['labels']
                self.assertLessEqual(service['spec']['selector'].items(), labels.items())
        self.assertNotIn('Ingress', self.by_kind)
        # The queue drives maintenance, so the only CronJob is the results
        # sweep, which talks to nothing.
        self.assertEqual(set(self.by_kind.get('CronJob', {})), {'oldmodels-sweep-results'})

    # 4 ----------------------------------------------------------------------
    def test_every_pod_is_placed_bounded_and_baseline(self):
        specs = list(self.pod_specs())
        self.assertGreaterEqual(len(specs), 7)
        for kind, name, spec in specs:
            with self.subTest(pod=f'{kind}/{name}'):
                self.assertEqual(spec.get('nodeSelector'), self.values['nodeSelector'])
                for key in ('runtimeClassName', 'hostNetwork', 'hostPID', 'hostIPC'):
                    self.assertFalse(spec.get(key), key)
                for volume in spec.get('volumes', []):
                    self.assertNotIn('hostPath', volume)
                for container in spec.get('initContainers', []) + spec['containers']:
                    resources = container.get('resources', {})
                    for bound in ('requests', 'limits'):
                        self.assertTrue({'cpu', 'memory'} <= set(resources.get(bound, {})),
                                        f"{container['name']}: {bound} needs cpu and memory")
                    context = container.get('securityContext', {})
                    self.assertFalse(context.get('privileged'), container['name'])
                    self.assertLessEqual(set(context.get('capabilities', {}).get('add', [])), BASELINE_CAPS)
                    self.assertFalse(any(p.get('hostPort') for p in container.get('ports', [])))

    def test_memory_fits_the_documented_budget(self):
        """Every chart pod plus one GPU and one CPU worker must fit the
        documented requests.memory; limits must fit even with two of each in
        flight (an evicted warm worker still terminating while the next one
        starts)."""
        requests = sum(pod_memory(spec, 'requests') for _, _, spec in self.pod_specs())
        limits = sum(pod_memory(spec, 'limits') for _, _, spec in self.pod_specs())
        gpu = [t for t in self.workers.values() if t['gpu']]
        cpu = [t for t in self.workers.values() if not t['gpu']]
        worst_request = max(quantity(t['requests']['memory']) for t in gpu) + \
            max(quantity(t['requests']['memory']) for t in cpu)
        worst_limit = 2 * max(quantity(t['limits']['memory']) for t in gpu) + \
            2 * max(quantity(t['limits']['memory']) for t in cpu)
        self.assertLessEqual(requests + worst_request, BUDGET_REQUESTS_MEMORY,
                             f'{(requests + worst_request) / 2**30:.1f} GiB of requests')
        self.assertLessEqual(limits + worst_limit, BUDGET_LIMITS_MEMORY,
                             f'{(limits + worst_limit) / 2**30:.1f} GiB of limits')
        mini = self.container('Deployment', 'oldmodels-validate-dalle-mini', 'validate')['resources']
        self.assertEqual((mini['requests']['memory'], mini['limits']['memory']), ('1Gi', '4Gi'))

    # 5 ----------------------------------------------------------------------
    def test_control_runs_kubernetes_jobs_with_validators(self):
        env = env_of(self.container('Deployment', 'control', 'control'))
        self.assertIn(env.get('OLD_MODELS_JOB_DRIVER', 'kubernetes'), ('kubernetes',))
        self.assertEqual(env['OLD_MODELS_JOB_TTL_SECONDS'], str(self.values['dispatch']['workerJobTtlSeconds']))
        self.assertEqual(env['OLD_MODELS_ENABLED_MODELS'], ','.join(sorted(self.enabled)))
        self.assertRegex(env['OLD_MODELS_IMAGE_ID'], r'^im-[A-Za-z0-9_-]{1,200}$')
        self.assertEqual(env['OLD_MODELS_NAMESPACE'], ('field', 'metadata.namespace'))
        for name in ('OLD_MODELS_TLS_CERT', 'OLD_MODELS_TLS_KEY'):
            self.assertNotIn(name, env, 'control serves plain http, as in Compose')
        validators = json.loads(env['OLD_MODELS_PROMPT_VALIDATORS'])
        self.assertLessEqual({'vqgan-clip', 'dalle-mini'}, set(validators))
        # The same rule main.py applies before it will start.
        local = in_process_tokenizer()
        needed = {m for m in self.enabled if registry.spec_for(m).validates_prompt and m not in local}
        self.assertLessEqual(needed, set(validators))
        for model, url in validators.items():
            with self.subTest(validator=model):
                parsed = urlsplit(url)
                self.assertEqual((parsed.scheme, parsed.path), ('http', '/validate'))
                service = self.get('Service', parsed.hostname)
                self.assertEqual(service['spec']['ports'][0]['port'], parsed.port)
                pod = self.container('Deployment', parsed.hostname, 'validate')
                self.assertEqual(env_of(pod)['OLD_MODELS_MODEL_ID'], model)
                self.assertEqual(env_of(pod)['OLD_MODELS_VALIDATE_PORT'], str(parsed.port))

    def test_experimental_gpu_reaches_control_and_needs_an_enabled_port(self):
        """registry.experimental_models() reads the same variable in control;
        without it SDXL keeps its pinned L4 and the catalog refuses this card."""
        env = env_of(self.container('Deployment', 'control', 'control'))
        self.assertEqual(env.get('OLD_MODELS_EXPERIMENTAL_GPU_MODELS', ''),
                         ','.join(sorted(self.values.get('experimentalGpu', []))))
        for model in self.values.get('experimentalGpu', []):
            self.assertIn(model, registry.EXPERIMENTAL)
            self.assertIn(model, self.enabled)
        refused = render('--set', 'image.tag=t', '--set', 'enabledModels.sdxl=false',
                         '--set', 'experimentalGpu={sdxl}', check=False)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn('not in enabledModels', refused.stderr)
        refused = render('--set', 'image.tag=t', '--set', 'experimentalGpu={controlnet}', check=False)
        self.assertIn('no experimental GPU port', refused.stderr)

    def test_runtime_class_reaches_gpu_workers_only(self):
        """backend.py applies a template's runtimeClassName to GPU workers; the
        chart's own pods never need the card."""
        by_kind = index(documents('--set', 'image.tag=t', '--set', 'runtimeClassName=nvidia'))
        workers = json.loads(by_kind['ConfigMap']['oldmodels-workers']['data']['workers.json'])
        self.assertTrue(any(t['gpu'] for t in workers.values()))
        self.assertTrue(any(not t['gpu'] for t in workers.values()))
        for name, template in workers.items():
            with self.subTest(template=name):
                self.assertEqual(template.get('runtimeClassName'), 'nvidia' if template['gpu'] else None)
        for kind in ('Deployment', 'StatefulSet', 'Job', 'CronJob'):
            for name, doc in by_kind.get(kind, {}).items():
                spec = doc['spec']['jobTemplate']['spec'] if kind == 'CronJob' else doc['spec']
                self.assertNotIn('runtimeClassName', spec['template']['spec'], f'{kind}/{name}')

    def test_job_ttl_outlasts_the_longest_attempt(self):
        """OLD_MODELS_JOB_TTL_SECONDS also ages out warm handoff records
        (backend.py HANDOFF_TTL_SECONDS), so it must outlive any deadline
        validation.py accepts, plus a minute."""
        floor = longest_deadline() + 60
        for path in (VALUES, CHART / 'values.yaml'):
            with self.subTest(values=path.name):
                self.assertGreaterEqual(yaml.safe_load(path.read_text())['dispatch']['workerJobTtlSeconds'], floor)
        env = env_of(self.container('Deployment', 'control', 'control'))
        self.assertGreaterEqual(int(env['OLD_MODELS_JOB_TTL_SECONDS']), floor)
        # The chart's own guard sits exactly at that floor.
        self.assertEqual(render('--set', 'image.tag=t', '--set', f'dispatch.workerJobTtlSeconds={floor}').returncode, 0)
        refused = render('--set', 'image.tag=t', '--set', f'dispatch.workerJobTtlSeconds={floor - 1}', check=False)
        self.assertIn('workerJobTtlSeconds must be at least', refused.stderr)

    def test_control_never_runs_twice(self):
        # Two control pods during a rollout would each start a warm sd-1-4 Job.
        self.assertEqual(self.get('Deployment', 'control')['spec']['strategy'], {'type': 'Recreate'})

    # Artifacts ---------------------------------------------------------------
    def test_fetch_job_order_and_commands(self):
        _, spec = self.fetch_job()
        inits = [c['name'] for c in spec['initContainers']]
        templates = sorted(self.workers)
        self.assertEqual(inits, ['prepare', 'musicvae', *(f'pull-{t}' for t in templates)])
        musicvae = self.container('Job', self.fetch_job()[0], 'musicvae', init=True)['command'][-1]
        steps = [line.strip() for line in musicvae.splitlines() if line.strip()]
        self.assertEqual(steps[:2], ['python3 /app/oldmodels download --docker musicvae --home /data',
                                     'python3 /app/oldmodels verify --docker musicvae --home /data'])
        self.assertTrue(steps[-2].startswith('touch /data/models/.musicvae-verified'), steps)
        [fetch] = spec['containers']
        selection = ' '.join(sorted(self.enabled))
        script = fetch['command'][-1]
        self.assertIn(f'python3 /app/oldmodels download --docker {selection} --home /data', script)
        self.assertIn(f'python3 /app/oldmodels verify --docker {selection} --home /data', script)
        # Never chmod a directory the kubelet created for a subPath as root.
        self.assertIn('find /data/models -type d -user 65534 -exec chmod 755 {} +', script)
        self.assertNotRegex(script, r'-type d -exec chmod')
        self.assertEqual(fetch['image'], f'{self.registry}/fetch:test')

    def test_fetch_prepulls_every_worker_image(self):
        _, spec = self.fetch_job()
        pulls = {c['name']: c for c in spec['initContainers'] if c['name'].startswith('pull-')}
        self.assertEqual({c['image'] for c in pulls.values()}, {t['image'] for t in self.workers.values()})
        for container in pulls.values():
            self.assertEqual(container['command'], ['true'])
            self.assertEqual(env_of(container).get('NVIDIA_VISIBLE_DEVICES'), 'void')
            self.assertLessEqual(quantity(container['resources']['limits']['memory']), 64 * 2**20)

    def test_web_waits_for_verified_musicvae(self):
        """`next start` scans public/ once, so web may only start after the
        fetch Job has written its marker, and the marker must be the same file
        on the same volume, outside the directory web serves."""
        job, spec = self.fetch_job()
        musicvae = self.container('Job', job, 'musicvae', init=True)
        written = re.search(r'touch (\S+)', musicvae['command'][-1]).group(1)
        marker = written_to(claim_mounts(spec, musicvae, MODELS_CLAIM), written)
        self.assertEqual(marker, '.musicvae-verified')
        web = self.pod('Deployment', 'web')
        self.assertEqual(web['initContainers'][-1]['name'], 'wait-musicvae')
        wait = web['initContainers'][-1]
        script = wait['command'][-1]
        checked = re.search(r'until \[ -f (\S+) \]', script).group(1)
        self.assertIn(checked, seen_at(claim_mounts(web, wait, MODELS_CLAIM), marker))
        self.assertTrue(all(m.get('readOnly') for m in wait['volumeMounts']))
        self.assertRegex(script, r'-ge \d+ \]', 'the wait must be bounded')
        self.assertIn('exit 1', script)
        served = claim_mounts(web, self.container('Deployment', 'web', 'web'), MODELS_CLAIM)
        self.assertEqual(served, [(MUSICVAE_DIR, 'musicvae')])
        self.assertFalse(seen_at(served, marker), 'the marker must not be served')

    def test_every_artifact_lands_where_its_consumer_reads(self):
        """Follow each manifest path from tools/local/assets.py through the
        fetch Job's mounts to the volume, then through each consumer's mounts to
        the path that consumer reads."""
        job, spec = self.fetch_job()
        [fetch] = spec['containers']
        home = re.search(r'--home (\S+)', fetch['command'][-1]).group(1)
        fetch_mounts = claim_mounts(spec, fetch, MODELS_CLAIM)
        control = self.container('Deployment', 'control', 'control')
        control_mounts = claim_mounts(self.pod('Deployment', 'control'), control, MODELS_CLAIM)
        tokenizer = env_of(control)['OLD_MODELS_TOKENIZER_DIR']
        tokenizer_files = 0
        subpaths_used = set()
        for model in sorted(self.enabled):
            name = registry.SPECS[model].template
            template = self.workers[name]
            worker_mounts = [(template.get('modelsRoot', '/opt/models'), '')] + \
                [(m['mountPath'], m['subPath']) for m in template.get('extraMounts', [])]
            dockerfile = (ROOT / f'deploy/docker/worker-{name}.Dockerfile').read_text()
            for entry in files_for(model):
                with self.subTest(model=model, path=entry['path']):
                    relative = written_to(fetch_mounts, f"{home}/models/{entry['path']}")
                    self.assertEqual(relative, entry['path'], 'image models land at the volume root')
                    visible = seen_at(worker_mounts, relative)
                    self.assertTrue(visible, 'not visible to the worker')
                    for mount_path, sub in worker_mounts[1:]:
                        if relative.startswith(sub + '/'):
                            subpaths_used.add((name, sub))
                    if 'modelsRoot' in template:
                        top = relative.split('/')[0]
                        self.assertIn(f"{template['modelsRoot']}/{top}", dockerfile,
                                      'the image must read the archive where modelsRoot puts it')
                    if relative.startswith('sd14/clip-vit-large-patch14/'):
                        [path] = seen_at(control_mounts, relative)
                        self.assertTrue(path.startswith(tokenizer + '/'), path)
                        tokenizer_files += 1
        if 'sd-1-4' in self.enabled:
            self.assertGreater(tokenizer_files, 0, 'the control tokenizer has no files')
        for name, template in self.workers.items():
            for mount in template.get('extraMounts', []):
                self.assertIn((name, mount['subPath']), subpaths_used, f"{name}: empty subPath {mount['subPath']}")
        # The DALL-E Mini validator tokenizes from the archive.
        if 'dalle-mini' in self.enabled:
            source = (ROOT / 'services/workers/dalle_mini/tokenizer.py').read_text()
            root = re.search(r"ROOT\s*=\s*Path\('([^']+)'\)", source).group(1)
            validator = self.container('Deployment', 'oldmodels-validate-dalle-mini', 'validate')
            mounts = claim_mounts(self.pod('Deployment', 'oldmodels-validate-dalle-mini'), validator, MODELS_CLAIM)
            seen = [p for e in files_for('dalle-mini') for p in seen_at(mounts, e['path'])]
            self.assertTrue(any(p.startswith(root + '/') for p in seen), root)
        # MusicVAE: written into the checkout by the musicvae step, served by web
        # from exactly the path the launcher wrote. Files outside the mount are
        # git-tracked, so they are in both images already and only verified.
        if 'musicvae' in self.media:
            step = self.container('Job', job, 'musicvae', init=True)
            step_mounts = claim_mounts(spec, step, MODELS_CLAIM)
            web = self.container('Deployment', 'web', 'web')
            web_mounts = claim_mounts(self.pod('Deployment', 'web'), web, MODELS_CLAIM)
            for entry in files_for('musicvae'):
                with self.subTest(musicvae=entry['path']):
                    target = '/app/' + entry['path']
                    relative = written_to(step_mounts, target)
                    if relative is None:
                        if git_tracked(entry['path']) is not None:
                            self.assertTrue(git_tracked(entry['path']), 'neither fetched to the volume nor in git')
                        self.assertFalse(target.startswith(MUSICVAE_DIR + '/'))
                        continue
                    self.assertEqual(seen_at(web_mounts, relative), [target])

    # Results -----------------------------------------------------------------
    def test_results_are_swept(self):
        cron = self.get('CronJob', 'oldmodels-sweep-results')['spec']
        self.assertRegex(cron['schedule'], r'^\d{1,2} \* \* \* \*$', 'hourly')
        self.assertEqual(cron['concurrencyPolicy'], 'Forbid')
        self.assertEqual((cron['successfulJobsHistoryLimit'], cron['failedJobsHistoryLimit']), (1, 1))
        spec = self.pod('CronJob', 'oldmodels-sweep-results')
        self.assertEqual(spec['securityContext']['runAsUser'], 65534)
        [sweep] = spec['containers']
        self.assertTrue(sweep['securityContext']['readOnlyRootFilesystem'])
        self.assertEqual(sweep['image'], f'{self.registry}/fetch:test')
        self.assertEqual(claim_mounts(spec, sweep, RESULTS_CLAIM), [('/results', '')])
        minutes = self.values.get('results', {}).get('ttlHours', 24) * 60
        script = sweep['command'][-1]
        self.assertIn(f'find /results -mindepth 1 -maxdepth 1 ! -name .handoff -mmin +{minutes} -exec rm -rf {{}} +', script)
        self.assertIn(f'find /results/.handoff -mindepth 1 -maxdepth 1 -type f -mmin +{minutes}', script)
        labels = self.get('CronJob', 'oldmodels-sweep-results')['spec']['jobTemplate']['spec']['template']['metadata']['labels']
        policy = self.get('NetworkPolicy', 'oldmodels-sweep')['spec']
        self.assertLessEqual(policy['podSelector']['matchLabels'].items(), labels.items())
        self.assertEqual((policy['ingress'], policy['egress']), ([], []))
        self.assertEqual(set(policy['policyTypes']), {'Ingress', 'Egress'})

    # Network -----------------------------------------------------------------
    def test_workers_are_isolated_by_network_policy(self):
        policy = self.get('NetworkPolicy', 'oldmodels-workers')['spec']
        # backend.py _labels, which the control service stamps on every worker.
        self.assertEqual(policy['podSelector']['matchLabels'],
                         {'app.kubernetes.io/name': 'oldmodels', 'app.kubernetes.io/component': 'worker'})
        self.assertEqual(policy['egress'], [])
        [rule] = policy['ingress']
        self.assertEqual(rule['ports'], [{'protocol': 'TCP', 'port': 8080}])
        self.assertEqual(rule['from'][0]['podSelector']['matchLabels']['app.kubernetes.io/component'], 'control')

    def test_dns_and_api_egress_can_be_pinned(self):
        """With ports and CIDRs listed, DNS and API egress go nowhere else."""
        cidr = [{'ipBlock': {'cidr': '10.1.0.0/16'}}]
        dns = {('UDP', 53), ('TCP', 53), ('UDP', 1053), ('TCP', 1053)}
        by_kind = index(documents(
            '--set', 'image.tag=t',
            '--set-json', 'security.apiServer={"ports":[{"protocol":"TCP","port":8443}],"cidrs":["10.1.0.0/16"]}',
            '--set-json', 'security.dns.cidrs=["10.1.0.0/16"]'))
        for name in ('oldmodels-web', 'oldmodels-queue', 'oldmodels-control', 'oldmodels-fetch'):
            with self.subTest(policy=name):
                rules = by_kind['NetworkPolicy'][name]['spec']['egress']
                ports = [{(p['protocol'], p['port']) for p in r['ports']} for r in rules]
                self.assertIn(dns, ports)
                self.assertEqual(rules[ports.index(dns)].get('to'), cidr)
                # Nothing leaves on a bare port rule.
                self.assertTrue(all(r.get('to') for r in rules), rules)
        rules = by_kind['NetworkPolicy']['oldmodels-control']['spec']['egress']
        api = [r for r in rules if [(p['protocol'], p['port']) for p in r['ports']] == [('TCP', 8443)]
               and 'podSelector' not in r['to'][0]]
        self.assertEqual(api, [{'ports': [{'protocol': 'TCP', 'port': 8443}], 'to': cidr}])

    def test_default_egress_stays_portable(self):
        by_kind = index(documents('--set', 'image.tag=t', '--set', 'image.registry=r.example/o',
                                  '--set', 'expectedGpu=X', values=None))
        rules = by_kind['NetworkPolicy']['oldmodels-control']['spec']['egress']
        bare = [{p['port'] for p in r['ports']} for r in rules if 'to' not in r]
        self.assertIn({53, 1053}, bare)
        self.assertIn({443, 6443, 8443, 16443}, bare)

    def test_render_refuses_what_cannot_work(self):
        cases = {
            'image.tag is required': [],
            'image.registry is required': ['--set', 'image.tag=t', '--set', 'image.registry='],
            'has no Kubernetes worker template': ['--set', 'image.tag=t', '--set', 'enabledModels.deepdream=true'],
            'loopback http origin': ['--set', 'image.tag=t', '--set', 'origin=https://example.org'],
            'expectedGpu is required': ['--set', 'image.tag=t', '--set', 'expectedGpu='],
            'media sidecar': ['--set', 'image.tag=t', '--set', 'media.vits=true'],
            'security.dns.ports must not be empty': ['--set', 'image.tag=t', '--set', 'security.dns.ports=null'],
        }
        for message, extra in cases.items():
            with self.subTest(message=message):
                result = render(*extra, check=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)


if __name__ == '__main__':
    unittest.main()
