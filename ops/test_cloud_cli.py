"""No real Docker, network, keys or project .env. Run python3 -B -m unittest ops.test_cloud_cli."""

import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('cloud_cli', ROOT / 'ops/cloud_cli.py')
cli = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cli)

FAKE = '''#!/usr/bin/python3 -IB
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
assert args[:2] == ['--host', 'unix:///var/run/docker.sock']
assert 'AI_API_KEY' not in os.environ and 'COMPOSE_FILE' not in os.environ
with open('calls', 'a') as f:
    print(json.dumps(args[2:]), file=f)
print('private-marker', file=sys.stderr)
if Path('fail').exists():
    print('private-marker')
    sys.exit(1)
if 'info' in args:
    print(json.dumps({'runc': {}} if Path('missing').exists() else {'runsc': {}}))
elif 'inspect' in args:
    if 'Config.Env' in ' '.join(args):
        envs = ['PATH=/usr/bin']
        if not Path('no_browser_flag').exists():
            envs.append('ENABLE_BROWSER=1')
        if not Path('no_compute_flag').exists():
            envs.append('ENABLE_COMPUTE=1')
        print(json.dumps(envs))
    else:
        print('runc none true true' if Path('wrong').exists() else 'runsc none true true')
elif '--no-interpolate' in args:
    runtime = 'runc' if Path('unsafe').exists() else 'runsc'
    print(json.dumps({'services': {'runner': {'runtime': runtime, 'network_mode': 'none', 'read_only': True}}}))
elif 'ps' in args:
    for service in 'api db redis caddy beat worker runner pilot chatgpt copilot'.split():
        state = 'exited' if service == 'beat' and Path('down').exists() else 'running'
        print(json.dumps(dict(Service=service, State=state, Health='healthy', ID='a'*12, Command='private-marker')))
elif 'exec' in args:
    if '-c' in args:
        print('RUNNER_OK')
    else:
        for case in ('sh', 'python', 'js', 'CSV recipe', 'extended job 31001 ms', 'default deadline; no partial files'):
            print('PASS:', case)
    print('private-marker')
else:
    print('private-marker')
'''


class TestCLI(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.addCleanup(os.chdir, Path.cwd())
        self.addCleanup(os.umask, os.umask(0o077))
        os.chdir(self.root)
        shutil.copy(ROOT / '.env.example', '.')
        Path('docker').write_text(FAKE)
        Path('docker').chmod(0o700)
        Path('dirname').symlink_to(shutil.which('dirname'))
        self.env = Path('.env')
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(cli, 'ROOT', self.root))
        self.stack.enter_context(patch.dict(os.environ, {'PATH': str(self.root), 'HOME': str(self.root),
                                                         'COMPOSE_FILE': 'other.yaml', 'AI_API_KEY': 'private-marker'}, clear=True))
        self.stack.enter_context(patch.object(cli.secrets, 'token_hex', side_effect=['1'*64, '2'*64, '3'*64]))
        self.https = self.stack.enter_context(patch.object(cli.http.client, 'HTTPSConnection'))
        self.response = self.https.return_value.getresponse.return_value
        self.response.status = 200
        self.response.headers.get_content_type.return_value = 'application/json'
        self.response.read.return_value = b'{"ok":true}'

    def call(self, *args, error=False):
        out = io.StringIO()
        with patch.object(sys, 'argv', ['cloud.sh', *args]), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            if error:
                with self.assertRaises(cli.Error) as exc:
                    cli.main()
                print(exc.exception)
            else:
                cli.main()
        for marker in ('private-marker', '1'*64, '2'*64, '3'*64):
            self.assertNotIn(marker, out.getvalue())
        return out.getvalue()

    def calls(self):
        return [json.loads(line) for line in Path('calls').read_text().splitlines()]

    def test_muse(self):
        self.call('init', '--domain', 'example.com', '--provider', 'muse')
        self.assertIn('AI_MODEL=muse-spark-1.3', self.env.read_text())
        self.call('config',error=True)
        self.env.write_text(self.env.read_text().replace('MUSE_API_KEY=', 'MUSE_API_KEY=offline-example'))
        self.call('config')
        self.env.write_text(self.env.read_text().replace('AI_BASE_URL=', 'AI_BASE_URL=https://elsewhere.invalid'))
        self.call('config',error=True)

    def test_init(self):
        with patch.object(sys.stdin, 'isatty', return_value=True), patch('builtins.input', side_effect=['example.com', 'chatgpt', 'y', '', '']):
            self.call('init')
        data = self.env.read_text()
        self.assertIn('DOMAIN=example.com\n', data)
        self.assertIn('CLOUD_PROFILES=base,browser,chatgpt\n', data)
        self.assertIn('AI_MODEL=auto\n', data)
        self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
        self.assertFalse(Path('secrets').exists())
        self.call('init')
        self.call('init', '--compute', error=True)
        self.assertEqual(self.env.read_text(), data)
        self.assertFalse(Path('calls').exists())

    def test_same_profiles_everywhere(self):
        self.call('init', '--domain', 'example.com', '--provider', 'copilot', '--browser', '--compute', '--chatgpt')
        self.call('config')
        self.call('up', error=True)  # owner enrollment required
        with patch.object(cli, 'enrollment') as check:
            self.call('up')
            check.assert_called_once()
        for cmd in ('ps', 'status', 'verify', 'stop'):
            self.call(cmd)
        self.assertIn('PASS: CSV recipe', self.call('compute-test', '--test-stand'))
        self.https.assert_called_once_with('example.com', timeout=10)
        self.https.return_value.request.assert_called_once_with('GET', '/api/health')
        prefix = ['compose', '--project-directory', str(self.root), '--env-file', '.env', '-f', 'compose.yaml',
                  '-f', 'browser.yaml', '-f', 'compute.yaml', '-f', 'copilot.yaml', '-f', 'chatgpt.yaml']
        commands = []
        for args in self.calls():
            if args[0] == 'compose':
                self.assertEqual(args[:len(prefix)], prefix)
                commands.append(args[len(prefix):])
        self.assertIn(['config', '-q'], commands)
        self.assertIn(['up', '-d', '--build', '--wait', '--wait-timeout', '300'], commands)
        self.assertIn(['stop'], commands)
        self.assertIn(['exec', '-T', 'worker', 'python', 'check_compute.py', '--test-stand'], commands)
        self.assertEqual(sum(c[0] == 'ps' for c in commands), 4)

    def test_compute_gates(self):
        self.call('init', '--domain', 'example.com', '--provider', 'chatgpt', '--compute')
        self.call('compute-test', error=True)
        with patch.object(cli, 'enrollment'):
            for marker in ('missing', 'unsafe'):
                Path(marker).touch()
                self.call('up', error=True)
                self.call('compute-test', '--test-stand', error=True)
                self.call('stop')
                Path(marker).unlink()
        Path('wrong').touch()
        self.call('compute-test', '--test-stand', error=True)
        self.assertFalse(any('up' in args or 'exec' in args for args in self.calls()))

    def test_no_unsolicited_profiles_or_disclosure(self):
        self.call('init', '--domain', 'example.com', '--provider', 'openai')
        self.call('config', error=True)
        self.env.write_text(self.env.read_text().replace('AI_MODEL=', 'AI_MODEL=sample').replace(
            'AI_API_KEY=', "AI_API_KEY='private-marker$#'"))
        self.call('config')
        self.call('compute-test', '--test-stand', error=True)
        Path('fail').touch()
        self.call('config', error=True)
        for args in self.calls():
            self.assertEqual(args.count('-f'), 1)
            self.assertNotIn('private-marker', str(args))

    def test_refuse_unsafe_settings(self):
        self.call('init', '--domain', 'example.com', '--provider', 'copilot')
        original = self.env.read_text()
        for line in ('COMPOSE_FILE=other.yaml', 'DOMAIN=duplicate', 'BAD=$(touch injected)', 'HOME=/tmp'):
            self.env.write_text(original + line + '\n')
            self.call('config', error=True)
        self.env.write_text(original.replace('AI_API_KEY=', 'AI_API_KEY=$(touch injected)'))
        self.call('config', error=True)
        self.env.write_text(original.replace('base,copilot', 'base'))
        self.call('config', error=True)
        self.env.write_text(original)
        self.env.chmod(0o644)
        self.call('config', error=True)
        self.env.unlink()
        self.env.symlink_to('missing-target')
        self.call('init', '--domain', 'example.com', '--provider', 'openai', error=True)
        self.assertFalse(Path('missing-target').exists())
        self.assertFalse(Path('calls').exists())
        self.assertFalse(Path('injected').exists())

    def test_verify_fails_closed(self):
        self.call('init', '--domain', 'example.com', '--provider', 'chatgpt')
        Path('down').touch()
        self.call('verify', error=True)
        self.https.assert_not_called()
        Path('down').unlink()
        self.response.status = 302
        self.call('verify', error=True)
        self.response.status = 200
        self.response.read.return_value = b'{"ok":1}'
        self.call('verify', error=True)

    def test_ui_provider_zero_env_keys(self):
        self.call('init', '--domain', 'example.com', '--provider', 'ui', '--browser', '--compute')
        data = self.env.read_text()
        self.assertIn('AI_PROVIDER=ui\n', data)
        self.assertIn('COMPOSE_FILE=compose.yaml:browser.yaml:compute.yaml\n', data)
        self.assertIn('BROWSER_POLICY=public\n', data)
        self.assertIn('RUNNER_MEM=512m\n', data)
        self.assertIn('RUNNER_PIDS=128\n', data)
        self.call('config')
        # Reject RUNNER_PIDS < 64
        self.env.write_text(data.replace('RUNNER_PIDS=128', 'RUNNER_PIDS=32'))
        self.call('config', error=True)
        # Reject invalid BROWSER_POLICY
        self.env.write_text(data.replace('BROWSER_POLICY=public', 'BROWSER_POLICY=any'))
        self.call('config', error=True)
        # Reject mismatched COMPOSE_FILE
        self.env.write_text(data.replace('COMPOSE_FILE=compose.yaml:browser.yaml:compute.yaml', 'COMPOSE_FILE=compose.yaml'))
        self.call('config', error=True)
        # Restore valid .env and verify missing container flag detection
        self.env.write_text(data)
        Path('no_browser_flag').touch()
        self.call('verify', error=True)
        Path('no_browser_flag').unlink()
        # Verify /api/health capability check catches browser=false
        self.response.read.return_value = b'{"ok":true,"browser":false,"compute":true}'
        self.call('verify', error=True)
        self.response.read.return_value = b'{"ok":true,"browser":true,"compute":true}'
        self.call('verify')

    def test_launcher(self):
        self.call('init', '--domain', 'example.com', '--provider', 'chatgpt')
        shutil.copy(ROOT / 'cloud.sh', '.')
        Path('cloud.sh').chmod(0o750)
        Path('ops').mkdir()
        shutil.copy(ROOT / 'ops/cloud_cli.py', 'ops')
        cmd = [str(self.root / 'cloud.sh'), 'config']
        result = subprocess.run(cmd, cwd=self.root / 'ops', capture_output=True)
        self.assertEqual(result.returncode, 0)
        self.assertNotIn(b'private-marker', result.stdout + result.stderr)
        self.assertIn('chatgpt.yaml', self.calls()[0])


if __name__ == '__main__':
    unittest.main()
