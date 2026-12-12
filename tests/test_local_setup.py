"""Run the local setup checks without a daemon, GPU, network or downloads."""
import contextlib
import hashlib
import io
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools/local'))
import assets
import doctor


class SetupChecks(unittest.TestCase):
    def test_shared_download_and_cache_counted_once(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)
            item = {'path': 'shared.bin', 'bytes': 2**20, 'url': 'https://example.org/model'}
            out = io.StringIO()
            with patch.object(assets, 'files_for', return_value=[item]), contextlib.redirect_stdout(out):
                self.assertEqual(assets.download_plan({'one', 'two'}, home), [])
                self.assertFalse((home/'models').exists())
                (home/'models').mkdir()
                (home/'models/shared.bin').write_bytes(b'x' * item['bytes'])
                self.assertEqual(assets.download_plan({'one', 'two'}, home), [])
            self.assertIn('1 unique, up to 1.0 MiB. Still needed: up to 1.0 MiB', out.getvalue())
            self.assertIn('Still needed: up to 0 MiB', out.getvalue())

    def test_manual_import_bad_size_and_low_disk(self):
        with TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()):
            home = Path(directory)
            with patch.object(assets, 'files_for', return_value=[{'path':'file','bytes':100}]), \
                 patch.object(assets.shutil, 'disk_usage') as usage:
                usage.return_value.free = 80
                issues = assets.download_plan({'one'}, home)
                self.assertTrue(any('manual import' in message for message in issues))
                self.assertTrue(any('volume' in message for message in issues))
                (home/'models').mkdir()
                (home/'models/file').write_bytes(b'x')
                self.assertTrue(any('Unexpected size' in message for message in assets.download_plan({'one'},home)))

    def test_manual_inventory_matches_the_four_manifests(self):
        counts = {name: len(assets.selected_files(name, True)) for name in assets.IMAGES | assets.MEDIA}
        self.assertEqual({name: n for name, n in counts.items() if n},
                         {'draw': 1, 'ganbreeder': 4, 'deepdream': 8, 'cogvideo': 12})

    def test_manual_archive_preview_and_import_are_offline(self):
        manual = {'path':'legacy/file', 'bytes':3, 'sha256':hashlib.sha256(b'abc').hexdigest()}
        online = dict(manual, path='legacy/extra', url='https://example.org/extra')
        with TemporaryDirectory() as directory, patch.object(assets, 'files_for', return_value=[online, manual]), \
             patch.object(assets, 'urlopen', side_effect=AssertionError('Unexpected network access')), \
             contextlib.redirect_stdout(io.StringIO()) as out:
            home = Path(directory)/'data'
            source = Path(directory)/'archive'
            path = source/manual['path']
            path.parent.mkdir(parents=True)

            def preview():
                return assets.download_plan({'legacy'}, home, detail=True, source=source, manual_only=True)

            self.assertIn('Missing file in source', preview()[0])
            path.write_bytes(b'x')
            self.assertIn('Unexpected size', preview()[0])
            path.write_bytes(b'xyz')
            self.assertIn('SHA-256', preview()[0])
            path.write_bytes(b'abc')
            self.assertEqual(preview(), [])
            self.assertIn('source (SHA-256 verified)', out.getvalue())
            self.assertFalse(home.exists())
            # Without --manual-only, --from still expects a complete offline archive.
            self.assertIn('legacy/extra', assets.download_plan({'legacy'}, home, source=source)[0])

            assets.prepare('legacy', home, source=source, manual_only=True)
            cached = home/'models'/manual['path']
            self.assertEqual(cached.read_bytes(), b'abc')
            self.assertFalse((home/'models'/online['path']).exists())
            path.unlink()
            self.assertEqual(preview(), [])
            self.assertIn('cache (SHA-256 verified)', out.getvalue())
            cached.write_bytes(b'bad')
            self.assertIn('in cache', preview()[0])
            self.assertEqual(cached.read_bytes(), b'bad')

    def test_incomplete_import_fails_before_copying_or_downloading(self):
        with TemporaryDirectory() as directory:
            home = Path(directory)/'empty'
            source = Path(directory)/'archive'
            cmd = [sys.executable, '-B', str(ROOT/'oldmodels'), 'download', '--docker', 'deepdream',
                   '--home', str(home), '--manual-only', '--from', str(source)]
            for args in (['--plan'], []):
                result = subprocess.run(cmd + args, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout.count('Missing file in source:'), 8)
                self.assertNotIn('dream.ipynb', result.stdout)
                self.assertFalse(home.exists())

    def test_memory_probe_can_be_unavailable(self):
        with patch.object(sys, 'platform', 'darwin'), \
             patch.object(subprocess, 'check_output', side_effect=PermissionError()):
            self.assertIsNone(doctor.memory_bytes())

    def test_native_checks_match_selected_workers(self):
        def probe(tool, *args):
            return {'node':'v22.23.0', 'pg_ctl':'PostgreSQL 17.4', 'postgres':'PostgreSQL 17.4',
                    'initdb':'PostgreSQL 17.4', 'xcode-select':'installed'}.get(tool, '')
        with patch.object(doctor, 'probe', side_effect=probe), \
             patch.object(doctor, 'binary', side_effect=lambda name:name), \
             patch.object(doctor.shutil, 'which', return_value='installed'):
            self.assertEqual(list(doctor.native_requirements({'vits','musicvae'})), [])
            self.assertIn('libx264', next(doctor.native_requirements({'modelscope'})))
        with patch.object(doctor, 'probe', return_value='v20.4.0'):
            self.assertIn('Node.js', next(doctor.native_requirements(set())))

    def test_cpu_only_video_selection(self):
        self.assertIn('MPS or CUDA', next(doctor.native_requirements({'text2video-zero'}, 'cpu')))

    def test_docker_daemon_and_hardware(self):
        api = '1.44'
        compose_gpu = False
        def probe(*cmd, input_text=None):
            if cmd[0] == 'nvidia-smi': return ''
            if cmd[1] == 'compose': return 'v2.30.0'
            if cmd[1] == '--host' and cmd[3] == 'version': return api
            if cmd[1] == '--host' and cmd[3] == 'compose':
                self.assertIn('config', cmd)
                return input_text if compose_gpu else ''
            self.fail('Unexpected check')
        with patch.dict(doctor.os.environ, {'DOCKER_HOST':'unix:///var/run/docker.sock', 'DOCKER_CONTEXT':''}), \
             patch.object(doctor, 'probe', side_effect=probe):
            self.assertEqual(list(doctor.docker_requirements({'vits'})), [])
            self.assertIn('1.45', next(doctor.docker_requirements({'dcgan'})))
            api = '1.45'
            self.assertEqual(list(doctor.docker_requirements({'dcgan'})), [])
            self.assertIn('Update Docker Compose', next(doctor.docker_requirements({'modelscope'})))
            compose_gpu = True
            self.assertIn('NVIDIA', next(doctor.docker_requirements({'modelscope'})))
            api = ''
            self.assertIn('Start Docker', next(doctor.docker_requirements({'vits'})))
            doctor.os.environ['DOCKER_HOST'] = 'ssh://example.invalid'
            self.assertIn('local Docker', next(doctor.docker_requirements({'vits'})))


if __name__ == '__main__':
    unittest.main()
