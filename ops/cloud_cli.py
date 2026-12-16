"""Private, local-only Compose wrapper. Never echo environment or subprocess output."""

import argparse
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
ENV = Path('.env')
DOMAIN_RE = re.compile(
    r'(?=.{4,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\Z')


def valid_domain(value):
    return bool(value) and value == value.lower() and bool(DOMAIN_RE.fullmatch(value))
OPTIONS = {'browser': 'pilot', 'compute': 'runner', 'copilot': 'copilot', 'chatgpt': 'chatgpt'}
PLANS = ('copilot', 'chatgpt')
PROVIDERS = ('ui', 'openai', 'anthropic', 'gemini', 'muse', *PLANS)
GENERATED = ('POSTGRES_PASSWORD', 'APP_PASSWORD', 'SECRET_KEY')
BASE = ('db', 'redis', 'api', 'worker', 'beat', 'caddy')


class Error(Exception):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Error('Invalid arguments. See ./cloud.sh --help; never pass credentials as arguments.')


def arguments():
    parser = Parser(prog='./cloud.sh', description='Local Compose for your own domain (DOMAIN in .env). See CLOUD-CLI.md.')
    sub = parser.add_subparsers(dest='action', required=True)
    init = sub.add_parser('init', help='Create private .env once; choose profiles here only')
    init.add_argument('--provider', choices=PROVIDERS, help='Skip interactive questions; use explicit profiles')
    init.add_argument('--domain', help='Public hostname for this install, e.g. agent.example.com (stored as DOMAIN in .env)')
    for name in OPTIONS:
        init.add_argument('--' + name, action='store_true', help='Include ' + name + '.yaml')
    sub.add_parser('config', help='Validate settings and Compose without dumping secrets')
    sub.add_parser('up', help='Check prerequisites, build and start; waits for Compose readiness')
    sub.add_parser('ps', aliases=['status'], help='Show service state and health only')
    sub.add_parser('verify', help='Check containers and public HTTPS /api/health')
    sub.add_parser('stop', help='Stop selected stack, preserving volumes')
    test = sub.add_parser('compute-test', help='Run worker IPC checks on an idle, empty test stand ONLY')
    test.add_argument('--test-stand', required=True, action='store_true')
    return parser.parse_args()


def choose(prompt, choices):
    while True:
        value = input(f'{prompt} [{choices[0]}]: ').strip().lower() or choices[0]
        if value in choices:
            return value
        print('Choose one of:', ', '.join(choices))


def compose_file_value(profiles):
    return ':'.join(['compose.yaml', *(p + '.yaml' for p in profiles[1:])])


def init(args, keys):
    if os.path.lexists(ENV):
        current, profiles = settings(keys)
        if ((args.provider and current.get('AI_PROVIDER') != args.provider)
                or (args.domain and current.get('DOMAIN') != args.domain.strip().lower())
                or any(getattr(args, p) and p not in profiles for p in OPTIONS)):
            raise Error('Requested settings differ from .env. No changes made.')
        print('Keeping existing .env unchanged. Profiles:', ', '.join(profiles))
        return
    provider = args.provider
    domain = (args.domain or '').strip().lower()
    if domain and not valid_domain(domain):
        raise Error('Invalid --domain: use a bare lowercase hostname, e.g. agent.example.com.')
    selected = {p for p in OPTIONS if getattr(args, p)}
    if not provider or not domain:
        if not sys.stdin.isatty():
            raise Error('Use a private terminal or init --domain HOST --provider NAME [profile flags].')
        print('Do not enter credentials here. Optional profiles require separate acceptance testing.')
        while not domain:
            domain = input('Domain (bare hostname, e.g. agent.example.com): ').strip().lower()
            if not valid_domain(domain):
                print('Use a bare lowercase hostname without scheme, port or path.')
                domain = ''
        provider = provider or choose('Provider (' + '/'.join(PROVIDERS) + ')', PROVIDERS)
        for p in OPTIONS:
            if p not in selected and p != provider and choose(f'Enable {p}.yaml? n/y', ('n', 'y')) == 'y':
                selected.add(p)
    if provider in PLANS:
        selected.add(provider)
    profiles = ['base'] + [p for p in OPTIONS if p in selected]
    values = {k: secrets.token_hex(32) for k in GENERATED}
    values.update(
        DOMAIN=domain,
        AI_PROVIDER=provider,
        AI_MODEL='auto' if provider in PLANS else 'muse-spark-1.3' if provider == 'muse' else '',
        BROWSER_POLICY='public',
        BROWSER_HOSTS='',
        RUNNER_MEM='512m',
        RUNNER_PIDS='128',
        COMPOSE_FILE=compose_file_value(profiles),
        CLOUD_PROFILES=','.join(profiles),
    )
    # Publish a complete file atomically without replacing even a dangling symlink.
    with tempfile.NamedTemporaryFile(mode='w', dir='.', prefix='.env.', encoding='utf-8') as f:
        for k in keys:
            f.write(f'{k}={values.get(k, "")}\n')
        f.flush()
        os.fsync(f.fileno())
        os.link(f.name, ENV)
    print('Created private .env. Profiles:', ', '.join(profiles))
    print('Privately save APP_PASSWORD, configure AI and enroll TOTP before up. See CLOUD-CLI.md.')


def settings(keys):
    try:
        with open(ENV, 'rb', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as f:
            s = os.fstat(f.fileno())
            if (not stat.S_ISREG(s.st_mode) or s.st_uid != os.geteuid() or s.st_nlink != 1
                    or stat.S_IMODE(s.st_mode) != 0o600 or s.st_size > 65536):
                raise Error('Require a private, owned .env (0600, regular file, no links, <=64 KiB).')
            raw = f.read().decode('utf-8')
    except OSError:
        raise Error('Cannot open .env. Check permissions or run ./cloud.sh init.') from None
    values = {}
    for n, line in enumerate(raw.split('\n'), 1):
        if not line or line.startswith('#'):
            continue
        key, sep, val = line.partition('=')
        # A strict subset of Compose dotenv: no expansion, shell, escapes or multiline.
        if (not sep or key not in keys or key in values or not val.isprintable()
                or not re.fullmatch(r'''(?:[a-zA-Z0-9_./:=,+@%|~-]*|'[^'\\]*')''', val)):
            raise Error(f'Invalid or duplicate .env entry at line {n}. See CLOUD-CLI.md.')
        values[key] = val[1:-1] if val.startswith("'") else val
    profiles = values.get('CLOUD_PROFILES', '').split(',')
    if profiles != ['base'] + [p for p in OPTIONS if p in profiles]:
        raise Error('Missing or invalid CLOUD_PROFILES in .env. No fallback.')
    return values, profiles


def validate(env, profiles):
    if not valid_domain(env.get('DOMAIN', '')):
        raise Error('Set DOMAIN in .env to your bare lowercase hostname, e.g. agent.example.com.')
    if (any(not re.fullmatch('[0-9a-f]{64}', env.get(k, '')) for k in GENERATED)
            or len({env[k] for k in GENERATED}) != 3):
        raise Error('Require three different 64-character lowercase hex secrets generated by init.')
    provider = env.get('AI_PROVIDER')
    model = env.get('AI_MODEL', '').strip()
    key = env.get('AI_API_KEY', '').strip()
    url = env.get('AI_BASE_URL', '')
    if provider not in PROVIDERS:
        raise Error('Invalid AI_PROVIDER.')
    if provider == 'ui':
        if url:
            raise Error('For AI_PROVIDER=ui configure custom Base URLs inside the Web UI.')
    elif provider in PLANS:
        if provider not in profiles or model != 'auto' or key or url:
            raise Error('Subscription requires its profile, AI_MODEL=auto and empty AI_API_KEY / AI_BASE_URL.')
    elif provider=='muse':
        if not env.get('MUSE_API_KEY','').strip() or not env['MUSE_API_KEY'].isascii() or url or key or model not in ('muse-spark-1.3','muse-wonder-1.0','muse-ember-1.1'):
            raise Error('For Muse set MUSE_API_KEY and a supported model; clear AI_API_KEY and AI_BASE_URL.')
    elif not key or not key.isascii() or not model or model == 'auto':
        raise Error('Set AI_API_KEY and AI_MODEL privately in .env before continuing.')
    if url:
        parsed = urlsplit(url)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username is not None
                or parsed.query or parsed.fragment):
            raise Error('AI_BASE_URL must be empty or a trusted HTTPS API root.')
    cf = env.get('COMPOSE_FILE', '').strip()
    if cf and cf != compose_file_value(profiles):
        raise Error('COMPOSE_FILE must match CLOUD_PROFILES (or be updated via ./cloud.sh init).')
    bpolicy = env.get('BROWSER_POLICY', '').strip().lower()
    if bpolicy and bpolicy not in ('public', 'allowlist', 'off'):
        raise Error('BROWSER_POLICY must be one of: public, allowlist, off.')
    rpids = env.get('RUNNER_PIDS', '').strip()
    if rpids:
        if not re.fullmatch(r'[0-9]{1,5}', rpids) or int(rpids) < 64:
            raise Error('RUNNER_PIDS must be an integer >= 64 (gVisor requires sentry thread headroom).')
    rmem = env.get('RUNNER_MEM', '').strip()
    if rmem:
        m = re.fullmatch(r'([0-9]+)([mMgG])', rmem)
        if not m:
            raise Error('RUNNER_MEM must look like 512m or 1g.')
        mb = int(m.group(1)) * (1024 if m.group(2).lower() == 'g' else 1)
        if mb < 256:
            raise Error('RUNNER_MEM must be at least 256m (512m recommended).')


def enrollment():
    folder = Path('secrets')
    seed = folder / 'owner_totp'
    try:
        d = folder.lstat()
        if stat.S_ISDIR(d.st_mode) and d.st_uid == os.geteuid() and stat.S_IMODE(d.st_mode) == 0o700:
            s = seed.lstat()
            if (stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_uid == s.st_gid == 10001
                    and stat.S_IMODE(s.st_mode) == 0o400 and s.st_size <= 64
                    and re.fullmatch(rb'[A-Z2-7]{32}\n?', seed.read_bytes())):
                return
    except OSError:
        pass
    raise Error('Complete private enrollment: secrets/ (0700), owner_totp (10001:10001, 0400). See AUTH.md.')


def docker(args, stage, capture=False):
    # Keep shell variables (including Compose overrides and credentials) out of interpolation.
    env = {k: os.environ[k] for k in ('HOME', 'PATH') if k in os.environ}
    try:
        result = subprocess.run(['docker', '--host', 'unix:///var/run/docker.sock', *args], env=env,
                                stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                stdout=subprocess.PIPE if capture else subprocess.DEVNULL)
    except OSError:
        raise Error('Cannot execute local Docker CLI. See DEPLOY.md.') from None
    if result.returncode:
        raise Error(f'{stage} failed. Check local Docker/Compose and project privately. Output withheld.')
    return result.stdout


def _check_profile_flags(rows, profiles):
    required = []
    if 'browser' in profiles:
        required.append(('browser', 'ENABLE_BROWSER=1'))
    if 'compute' in profiles:
        required.append(('compute', 'ENABLE_COMPUTE=1'))
    if not required:
        return
    for svc in ('api', 'worker'):
        matches = [r for r in rows if r.get('Service') == svc and r.get('State') == 'running']
        if len(matches) != 1:
            continue
        cid = matches[0].get('ID') or ''
        if not re.fullmatch('[0-9a-f]{12,64}', cid):
            continue
        raw = docker(['inspect', '--format', '{{json .Config.Env}}', cid], 'Container env inspection', True).strip()
        try:
            env_list = json.loads(raw) if raw else []
        except ValueError:
            env_list = []
        if not isinstance(env_list, list):
            continue
        env_set = set(env_list)
        for prof, flag in required:
            if flag not in env_set:
                raise Error(f'The api/worker containers are running without the {prof} profile ({flag}). Use ./cloud.sh up')


def report(compose, profiles, verify):
    raw = docker([*compose, 'ps', '--all', '--format', 'json'], 'Compose ps', True).strip()
    rows = json.loads(raw) if raw.startswith(b'[') else [json.loads(line) for line in raw.splitlines() if line.strip()]
    expected = [*BASE, *(OPTIONS[p] for p in profiles[1:])]
    ready = True
    runner_id = None
    for service in expected:
        matches = [r for r in rows if r['Service'] == service]
        if len(matches) != 1:
            print(service, 'missing' if not matches else 'multiple containers')
            ready = False
            continue
        row = matches[0]
        state, health = row.get('State'), row.get('Health') or '-'
        print(service, state if state in ('running', 'exited', 'restarting', 'paused', 'created') else 'unknown',
              health if health in ('healthy', 'unhealthy', 'starting', '-') else 'unknown')
        if state != 'running' or health not in (('healthy',) if service in ('api', 'db', 'redis', 'cloud') else ('healthy', '-')):
            ready = False
        if service == 'runner':
            runner_id = row.get('ID')
    if not verify:
        return
    if not ready:
        raise Error('Stack not ready. Check service state and retry.')
    _check_profile_flags(rows, profiles)
    if 'compute' in profiles:
        if not re.fullmatch('[0-9a-f]{12,64}', runner_id or ''):
            raise Error('Cannot identify runner.')
        fmt = '{{.HostConfig.Runtime}} {{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.State.Running}}'
        parts = docker(['inspect', '--format', fmt, runner_id], 'Runner inspection', True).decode().split()
        # RC4: runner sits on the internal egress_net (sole peer: the
        # authenticated egress proxy); legacy network none also accepted.
        isolated = len(parts) == 4 and (parts[1] == 'none' or parts[1].endswith('_egress_net'))
        if not isolated or parts[0] != 'runsc' or parts[2:] != ['true', 'true']:
            raise Error('Runner must be running under runsc, isolated '
                        '(network none or internal egress_net) and read-only root.')


def health(profiles=None, env=None):
    profiles = profiles or []
    env = env or {}
    conn = http.client.HTTPSConnection(env.get('DOMAIN', ''), timeout=10)
    try:
        conn.request('GET', '/api/health')
        response = conn.getresponse()
        body = response.read(4097)
        if (response.status == 200 and len(body) <= 4096 and response.headers.get_content_type() == 'application/json'):
            payload = json.loads(body)
            if payload.get('ok') is True:
                bpolicy = env.get('BROWSER_POLICY', 'public').strip().lower() or 'public'
                if 'browser' in profiles and bpolicy != 'off' and 'browser' in payload and not payload['browser']:
                    raise Error('The browser profile is enabled, but the API reports browser=false. Check BROWSER_POLICY/BROWSER_HOSTS and restart via ./cloud.sh up')
                if 'compute' in profiles and 'compute' in payload and not payload['compute']:
                    raise Error('The compute profile is enabled, but the API reports compute=false. Restart via ./cloud.sh up')
                return
    except Error:
        raise
    except (http.client.HTTPException, OSError, ValueError, AttributeError):
        pass
    finally:
        conn.close()
    raise Error('HTTPS /api/health failed. Check DNS, certificate, TCP 443 and API; retry after Caddy starts.')


def _runner_self_check(compose):
    try:
        out = docker(
            [*compose, 'exec', '-T', 'worker', 'python', '-c',
             "import lab; r = lab._exchange({'language':'python','code':'import numpy as np; print(int(np.array([1,2,3]).sum()))','inputs':{},'outputs':[]}); assert r['exit']==0 and '6' in r['output'], r; print('RUNNER_OK')"],
            'Runner self-check',
            True,
        )
        if b'RUNNER_OK' not in out:
            print('WARNING: runner numpy self-check did not confirm RUNNER_OK; consider raising RUNNER_PIDS/RUNNER_MEM.')
    except Error:
        print('WARNING: runner self-check skipped or failed; verify with ./cloud.sh compute-test --test-stand.')


def check_compute_config(config):
    """RC4 egress model: runner/sandbox sit only on the internal egress_net
    whose sole reachable peer is the authenticated egress proxy; the legacy
    network_mode: none layout is also accepted. Anything else is unsafe."""
    services = config.get('services') or {}
    networks = config.get('networks') or {}

    def nets(service):
        raw = service.get('networks') or {}
        return set(raw) if isinstance(raw, dict) else set(raw)

    for name in ('runner', 'sandbox'):
        svc = services.get(name)
        if not svc:
            continue
        isolated = svc.get('network_mode') == 'none' or nets(svc) == {'egress_net'}
        if svc.get('runtime') != 'runsc' or svc.get('read_only') is not True or not isolated:
            raise Error(
                f'Unsafe {name} settings: require runsc, read-only root and '
                'isolation (network none or internal egress_net only).')
    if any(nets(services.get(n) or {}) == {'egress_net'} for n in ('runner', 'sandbox')):
        if (networks.get('egress_net') or {}).get('internal') is not True:
            raise Error('Unsafe egress_net: must be internal: true.')
        egress = services.get('egress') or {}
        if nets(egress) != {'egress_net', 'egress_out'}:
            raise Error('Unsafe egress settings: proxy must bridge egress_net and egress_out only.')


def main():
    os.chdir(ROOT)
    os.umask(0o077)
    args = arguments()
    action = args.action
    keys = re.findall(r'^([A-Z_0-9]+)=', Path('.env.example').read_text(encoding='utf-8'), re.M)
    if not set((*GENERATED, 'DOMAIN', 'AI_PROVIDER', 'AI_MODEL', 'AI_API_KEY')).issubset(keys):
        raise Error('Incomplete .env.example.')
    keys.append('CLOUD_PROFILES')
    if action == 'init':
        return init(args, keys)
    env, profiles = settings(keys)
    compose = ['compose', '--project-directory', str(ROOT), '--env-file', '.env', '-f', 'compose.yaml']
    for p in profiles[1:]:
        compose.extend(['-f', p + '.yaml'])
    print('Profiles:', ', '.join(profiles), flush=True)
    # Leave diagnostics and shutdown available even if the runtime disappeared.
    if action in ('ps', 'status'):
        return report(compose, profiles, False)
    if action == 'stop':
        docker([*compose, 'stop'], 'Compose stop')
        print('Stopped. Volumes preserved.')
        return
    if action == 'compute-test' and 'compute' not in profiles:
        raise Error('compute-test requires the compute profile on a separate test stand.')
    validate(env, profiles)
    if action == 'up':
        enrollment()
    if 'compute' in profiles:
        runtimes = json.loads(docker(['info', '--format', '{{json .Runtimes}}'], 'Docker runtime check', True))
        if not isinstance(runtimes, dict) or 'runsc' not in runtimes:
            raise Error('gVisor runsc is not registered. Refusing to continue; no fallback.')
        data = docker([*compose, 'config', '--no-interpolate', '--format', 'json'], 'Compute config', True)
        check_compute_config(json.loads(data))
    docker([*compose, 'config', '-q'], 'Compose config')
    if action == 'config':
        print('Configuration valid. Enrollment checked separately by up.')
    elif action == 'up':
        print('Building and starting selected services; output withheld. This may take several minutes.', flush=True)
        docker([*compose, 'up', '-d', '--build', '--wait', '--wait-timeout', '300'], 'Compose up')
        if 'compute' in profiles:
            _runner_self_check(compose)
        print('Compose up finished. Run ./cloud.sh verify after TLS issuance.')
    else:
        report(compose, profiles, True)
        if action == 'verify':
            health(profiles, env)
            print('Service state and HTTPS /api/health OK. Test login and jobs separately.')
        else:
            data = docker([*compose, 'exec', '-T', 'worker', 'python', 'check_compute.py', '--test-stand'],
                          'Worker IPC checks', True)
            for label in (b'sh', b'python', b'js', b'CSV recipe'):
                if b'PASS: ' + label not in data.splitlines():
                    raise Error('Missing worker check result.')
                print('PASS:', label.decode())
            for label in (b'extended job',b'default deadline; no partial files'):
                if not any(line.startswith(b'PASS: '+label) for line in data.splitlines()):
                    raise Error('Missing duration or timeout test result.')
                print('PASS:',label.decode())


if __name__ == '__main__':
    try:
        main()
    except Error as e:
        sys.exit('cloud: ' + str(e))
    except (KeyboardInterrupt, EOFError):
        sys.exit('cloud: interrupted. Check status before retrying.')
    except Exception:
        # Even parsing errors may contain credentials or output from Docker.
        sys.exit('cloud: local file or command response error. Check permissions, settings and Compose version privately.')
