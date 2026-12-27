"""Synthetic crash logs. Splits are made by TEMPLATE, so test wording is never seen in training."""
import json, random, re

T = {
'dependency_unreachable': '''Error: connect ECONNREFUSED {ip}:{port}
psycopg2.OperationalError: connection to server at "{host}" ({ip}), port {port} failed: Connection refused
dial tcp {ip}:{port}: connect: connection refused
java.net.ConnectException: Connection refused
java.net.UnknownHostException: {host}
Error: getaddrinfo ENOTFOUND {host}
Error: getaddrinfo EAI_AGAIN {host}
dial tcp: lookup {host} on {ip}:53: no such host
could not translate host name "{host}" to address: Name or service not known
redis.exceptions.ConnectionError: Error {n} connecting to {host}:{port}. Connection refused.
MongoServerSelectionError: connect ETIMEDOUT {ip}:{port}
com.mysql.cj.jdbc.exceptions.CommunicationsException: Communications link failure
requests.exceptions.ConnectTimeout: HTTPConnectionPool(host='{host}', port={port}): Max retries exceeded with url: /{w}
kafka.errors.NoBrokersAvailable: NoBrokersAvailable
rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing {ip}:{port}"
[emerg] host not found in upstream "{host}" in /etc/nginx/conf.d/default.conf:{n}
context deadline exceeded while waiting for {host}:{port}
connect EHOSTUNREACH {ip}:{port}
ERROR cannot connect to {svc}
failed to reach {svc} at {host}: network is unreachable
Can't connect to MySQL server on '{host}' (111)
{svc} is not reachable after {n} attempts, giving up
socket.gaierror: [Errno -2] Name or service not known
upstream connect error or disconnect/reset before headers, reset reason: connection failure''',
'auth_failed': '''FATAL: password authentication failed for user "{user}"
Access denied for user '{user}'@'{ip}' (using password: YES)
WRONGPASS invalid username-password pair or user is disabled.
NOAUTH Authentication required.
MongoServerError: Authentication failed.
HTTP 401 Unauthorized from https://{host}/{w}
Error: Request failed with status code 401
Error: Request failed with status code 403
botocore.exceptions.ClientError: An error occurred (InvalidAccessKeyId) when calling the {W} operation
SignatureDoesNotMatch: The request signature we calculated does not match the signature you provided
rpc error: code = Unauthenticated desc = invalid token
JsonWebTokenError: invalid signature
TokenExpiredError: jwt expired
login failed for {user}: bad credentials
org.postgresql.util.PSQLException: FATAL: role "{user}" does not exist
invalid_client: Client authentication failed
Incorrect API key provided: {hex}
ACCESS_REFUSED - Login was refused using authentication mechanism PLAIN
SASL authentication failed for {host}
unable to authenticate to {svc}: token rejected
urllib.error.HTTPError: HTTP Error 403: Forbidden
server returned 401: credentials are not valid''',
'port_in_use': '''Error: listen EADDRINUSE: address already in use :::{port}
OSError: [Errno 98] Address already in use
listen tcp :{port}: bind: address already in use
java.net.BindException: Address already in use
[emerg] bind() to 0.0.0.0:{port} failed (98: Address already in use)
Web server failed to start. Port {port} was already in use.
[ERROR] Connection in use: ('0.0.0.0', {port})
Address already in use - bind(2) for "0.0.0.0" port {port} (Errno::EADDRINUSE)
(98)Address already in use: AH00072: make_sock: could not bind to address [::]:{port}
Could not create server TCP listening socket *:{port}: bind: Address already in use
could not bind IPv4 address "0.0.0.0": Address already in use
Something is already running on port {port}.
port {port} is taken by another process
Only one usage of each socket address is normally permitted: {port}
error: failed to listen on {port}, port occupied
address in use: 0.0.0.0:{port}''',
'permission_denied': '''PermissionError: [Errno 13] Permission denied: '{path}'
Error: EACCES: permission denied, open '{path}'
Error: EPERM: operation not permitted, unlink '{path}'
open {path}: permission denied
mkdir: cannot create directory '{path}': Permission denied
java.io.FileNotFoundException: {path} (Permission denied)
java.nio.file.AccessDeniedException: {path}
/bin/sh: {path}: Permission denied
exec {path}: permission denied
touch: cannot touch '{path}': Read-only file system
OSError: [Errno 30] Read-only file system: '{path}'
chown: changing ownership of '{path}': Operation not permitted
[emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)
initdb: error: could not change permissions of directory "{path}": Operation not permitted
Permission denied @ rb_sysopen - {path} (Errno::EACCES)
listen tcp 0.0.0.0:80: bind: permission denied
user {n} has no write access to {path}
find: '{path}': Permission denied
EROFS: read-only file system, mkdir '{path}'
the process is not allowed to write {path}''',
'missing_file': '''FileNotFoundError: [Errno 2] No such file or directory: '{path}'
Error: ENOENT: no such file or directory, open '{path}'
open {path}: no such file or directory
java.io.FileNotFoundException: {path} (No such file or directory)
java.nio.file.NoSuchFileException: {path}
cat: {path}: No such file or directory
[emerg] open() "{path}" failed (2: No such file or directory)
No such file or directory @ rb_sysopen - {path} (Errno::ENOENT)
python: can't open file '{path}': [Errno 2] No such file or directory
config file {path} not found
could not find configuration file {path}
Error: Cannot find module '/app/server.js'
Error: Cannot find module '/usr/src/app/dist/main.js'
Unable to access jarfile {path}
stat {path}: no such file or directory
template {path} does not exist
failed to load certificate file {path}: file does not exist
missing required file: {path}
std::fs::File::open {path}: Os {{ code: 2, kind: NotFound, message: "No such file or directory" }}
Cannot open {path}: No such file or directory at main.pl line {n}.''',
'missing_env': '''KeyError: '{ENV}'
Error: Missing required environment variable: {ENV}
{ENV} is not set
panic: {ENV} environment variable must be set
Error: {ENV} is not defined
{ENV}: unbound variable
{ENV}: parameter not set
key not found: "{ENV}" (KeyError)
required key {ENV} missing value
Could not resolve placeholder '{ENV}' in value "${{{ENV}}}"
Environment variable not found: {ENV}.
decouple.UndefinedValueError: {ENV} not found. Declare it as envvar or define a default value.
django.core.exceptions.ImproperlyConfigured: Set the {ENV} environment variable
Database is uninitialized and superuser password is not specified. You must specify {ENV}
You need to specify one of the following as an environment variable: {ENV}
config validation error: "{ENV}" is required
env: "{ENV}" is empty, refusing to start
please provide {ENV} in the environment
process.env.{ENV} is undefined
no value for {ENV}
expected {ENV} to be exported''',
'missing_module': '''ModuleNotFoundError: No module named '{mod}'
ImportError: cannot import name '{W}' from '{mod}'
Error: Cannot find module '{mod}'
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '{mod}' imported from /app/index.js
java.lang.ClassNotFoundException: com.{w}.{W}
java.lang.NoClassDefFoundError: com/{w}/{W}
Error: Could not find or load main class com.{w}.{W}
error while loading shared libraries: lib{mod}.so.{n}: cannot open shared object file: No such file or directory
cannot load such file -- {mod} (LoadError)
Can't locate {W}/{W}.pm in @INC (you may need to install the {W}::{W} module)
no required module provides package github.com/{w}/{mod}; to add it:
PHP Fatal error: Uncaught Error: Class "{W}" not found
Could not find gem '{mod}' in locally installed gems.
ImportError: lib{mod}.so.{n}: cannot open shared object file
Error: Cannot find module './{w}/{mod}'
Unable to resolve dependency {mod}
package {mod} is not installed
Could not load file or assembly '{W}.{W}, Version={n}.0.0.0'
npm ERR! missing: {mod}@{n}.0.0, required by app
java.lang.NoSuchMethodError: 'void com.{w}.{W}.{w}()'
ImportError: attempted relative import with no known parent package''',
'out_of_memory': '''FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
java.lang.OutOfMemoryError: Java heap space
java.lang.OutOfMemoryError: GC overhead limit exceeded
java.lang.OutOfMemoryError: Metaspace
MemoryError
fatal error: runtime: out of memory
terminate called after throwing an instance of 'std::bad_alloc'
numpy.core._exceptions._ArrayMemoryError: Unable to allocate {n} GiB for an array
Out of memory: Killed process {n} ({w})
RangeError: Array buffer allocation failed
Cannot allocate memory
torch.cuda.OutOfMemoryError: CUDA out of memory. Tried to allocate {n} MiB
PHP Fatal error: Allowed memory size of {n} bytes exhausted (tried to allocate {n} bytes)
[ERROR] Worker (pid:{n}) was sent SIGKILL! Perhaps out of memory?
memory allocation of {n} bytes failed
failed to allocate memory (NoMemoryError)
OOM command not allowed when used memory > 'maxmemory'.
insufficient memory for the Java Runtime Environment to continue
oom-kill: constraint=CONSTRAINT_MEMCG
process exceeded its memory limit of {n} MB
fork: retry: Resource temporarily unavailable, not enough memory''',
'disk_full': '''OSError: [Errno 28] No space left on device
Error: ENOSPC: no space left on device, write
write {path}: no space left on device
java.io.IOException: No space left on device
could not write to file "{path}": No space left on device
could not extend file "base/{n}/{n}": No space left on device
MISCONF Redis is configured to save RDB snapshots, but it is currently not able to persist on disk
Error: ENOSPC: System limit for number of file watchers reached
disk usage exceeded flood-stage watermark, index has read-only-allow-delete block
cp: error writing '{path}': No space left on device
sqlite3.OperationalError: database or disk is full
Disk quota exceeded: '{path}'
volume {path} is full
cannot create temp file for here-document: No space left on device
not enough free disk space on {path}
Error: EDQUOT: disk quota exceeded, write''',
'tls_error': '''ssl.SSLCertVerificationError: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed: unable to get local issuer certificate
Error: self signed certificate in certificate chain
Error: unable to verify the first certificate
x509: certificate signed by unknown authority
x509: certificate has expired or is not yet valid
x509: certificate is valid for {host}, not {host}
javax.net.ssl.SSLHandshakeException: PKIX path building failed: unable to find valid certification path to requested target
curl: (60) SSL certificate problem: self signed certificate
Error [ERR_TLS_CERT_ALTNAME_INVALID]: Hostname/IP does not match certificate's altnames
SSL_connect returned=1 errno=0 state=error: certificate verify failed (OpenSSL::SSL::SSLError)
remote error: tls: bad certificate
tls: handshake failure
ssl.SSLError: [SSL: WRONG_VERSION_NUMBER] wrong version number
CERT_HAS_EXPIRED: certificate has expired
[emerg] cannot load certificate key "{path}": PEM_read_bio_PrivateKey() failed
tls: private key does not match public key
server does not support SSL, but SSL was required
the certificate presented by {host} is not trusted''',
'database_schema': '''psycopg2.errors.UndefinedTable: relation "{w}" does not exist
ERROR: column "{w}" does not exist
sqlite3.OperationalError: no such table: {w}
Table '{w}.{w}' doesn't exist
Unknown column '{w}' in 'field list'
SequelizeDatabaseError: relation "{w}" does not exist
org.flywaydb.core.api.exception.FlywayValidateException: Validate failed: Migrations have failed validation
Error: P3009 migrate found failed migrations in the target database
alembic.util.exc.CommandError: Can't locate revision identified by '{hex}'
ActiveRecord::PendingMigrationError: Migrations are pending
FATAL: database "{w}" does not exist
Unknown database '{w}'
Dirty database version {n}. Fix and force version.
liquibase.exception.ValidationFailedException: Validation Failed: {n} change sets check sum
django.db.utils.ProgrammingError: relation "django_{w}" does not exist
SQLITE_ERROR: no such column: {w}
schema version {n} is older than the required version {n}
You have {n} unapplied migration(s).
duplicate column name: {w}
ORA-00942: table or view does not exist''',
'invalid_config': '''json.decoder.JSONDecodeError: Expecting ',' delimiter: line {n} column {n}
SyntaxError: Unexpected token }} in JSON at position {n}
yaml.scanner.ScannerError: mapping values are not allowed here
yaml: line {n}: did not find expected key
error converting YAML to JSON: yaml: unmarshal errors
[emerg] unknown directive "{w}" in {path}:{n}
[emerg] invalid number of arguments in "{w}" directive in {path}:{n}
toml.decoder.TomlDecodeError: Invalid value
invalid character '}}' looking for beginning of value
RangeError [ERR_SOCKET_BAD_PORT]: options.port should be >= 0 and < 65536. Received {n}
ValueError: invalid literal for int() with base 10: '{w}'
strconv.Atoi: parsing "{w}": invalid syntax
Failed to bind properties under '{w}.{w}' to java.lang.Integer
java.lang.NumberFormatException: For input string: "{w}"
org.yaml.snakeyaml.parser.ParserException: while parsing a block mapping
unknown flag: --{w}
flag provided but not defined: -{w}
error: unrecognized arguments: --{w}
Bad configuration option: {w}
ZodError: Invalid input: expected number, received string at "{w}"
Fatal error, can't open config file, bad directive or wrong number of arguments
invalid value "{w}" for setting {w}
unexpected token at '{{"{w}": ' (JSON::ParserError)
failed to parse {path}: syntax error on line {n}''',
'bad_command': '''/bin/sh: 1: {w}: not found
bash: {w}: command not found
exec: "{w}": executable file not found in $PATH
exec {path}: exec format error
exec {path}: no such file or directory
standard_init_linux.go:228: exec user process caused: exec format error
standard_init_linux.go:211: exec user process caused "no such file or directory"
env: can't execute '{w}': No such file or directory
/usr/bin/env: '{w}\\r': No such file or directory
npm ERR! Missing script: "{w}"
error Command "{w}" not found.
cannot execute binary file: Exec format error
OCI runtime exec failed: exec failed: unable to start container process
sh: {w}: not found
bundler: command not found: {w}
[FATAL tini (7)] exec {w} failed: No such file or directory
exec: {w}: not found
unknown command "{w}" for "app"
Error: No such command '{w}'.
the entrypoint {path} cannot be executed''',
'app_bug': '''TypeError: Cannot read properties of undefined (reading '{w}')
TypeError: {w}.{w} is not a function
ReferenceError: {w} is not defined
AttributeError: 'NoneType' object has no attribute '{w}'
TypeError: unsupported operand type(s) for +: 'int' and 'str'
IndexError: list index out of range
ZeroDivisionError: division by zero
NameError: name '{w}' is not defined
UnboundLocalError: local variable '{w}' referenced before assignment
TypeError: {w}() takes {n} positional arguments but {n} were given
java.lang.NullPointerException
java.lang.IllegalStateException: {w} already called
java.lang.ArrayIndexOutOfBoundsException: Index {n} out of bounds for length {n}
java.lang.ClassCastException: class {W} cannot be cast to class {W}
panic: runtime error: invalid memory address or nil pointer dereference
panic: runtime error: index out of range [{n}] with length {n}
panic: assignment to entry in nil map
fatal error: all goroutines are asleep - deadlock!
undefined method '{w}' for nil:NilClass (NoMethodError)
Segmentation fault (core dumped)
thread 'main' panicked at 'called `Option::unwrap()` on a `None` value', src/main.rs:{n}
RangeError: Maximum call stack size exceeded
RecursionError: maximum recursion depth exceeded
AssertionError: expected {n} to equal {n}
Can't call method "{w}" on undefined value at main.pl line {n}.
UnhandledPromiseRejectionWarning: TypeError: {w} is not iterable
System.NullReferenceException: Object reference not set to an instance of an object.
PHP Fatal error: Uncaught TypeError: {w}(): Argument #1 must be of type array, null given''',
'unknown': '''Server started on port {port}
Received SIGTERM, shutting down
Connected to {svc} successfully
Health check passed in {n} ms
exiting with code {n}
Error
An error occurred
Process finished
Listening at http://0.0.0.0:{port}
Configuration loaded from {path}
0 errors, {n} warnings
Cache memory usage: {n} MB
User {user} logged in
Rotated password for {user}
Certificate renewed for {host}
Applied {n} migrations
Disk usage {n}% on {path}
Shutdown complete
GET /{w} 200 {n}ms
Loaded {n} modules
unhandled error: null
fatal: see above
Permission check passed for {user}
Waiting for jobs
{w} stopped
Retrying in {n} seconds
Killed
job {n} done''',
}
LABELS = sorted(T)
WORDS = 'orders users invoice payment cart session profile search report worker catalog billing email shipping stock audit event queue token account product review image upload sync export metrics ledger tenant widget'.split()
MODS = 'express flask requests lodash numpy pandas django axios sinatra redis boto3 yaml uvicorn dotenv sharp grpc celery fastapi winston pg'.split()
ENVS = 'DATABASE_URL API_KEY JWT_SECRET REDIS_URL DB_HOST DB_PASSWORD S3_BUCKET PORT SMTP_HOST STRIPE_KEY POSTGRES_PASSWORD KAFKA_BROKERS APP_SECRET AWS_REGION SENTRY_DSN LOG_LEVEL'.split()
PATHS = ['/app/config.yaml', '/etc/app/settings.json', '/var/lib/data/app.db', '/data/uploads', '/var/log/app.log', '/certs/tls.key', '/tmp/cache/x', '/app/entrypoint.sh', '/config/app.toml', 'conf/app.properties', '/opt/service/run.sh']
SVCS = ['database', 'redis', 'postgres', 'kafka', 'the payment service', 'rabbitmq', 'elasticsearch', 'mongo', 'auth service', 'backend']

def fill(t, r):
    w = lambda: r.choice(WORDS)
    vals = {'ip': lambda: '.'.join(str(r.randint(1, 254)) for _ in range(4)), 'port': lambda: str(r.choice([80, 443, 3000, 3306, 5432, 6379, 8000, 8080, 9092, 27017, r.randint(1024, 65000)])),
        'n': lambda: str(r.choice([r.randint(1, 9), r.randint(10, 500), r.randint(1000, 99999)])), 'w': w, 'W': lambda: w().title(), 'mod': lambda: r.choice(MODS + WORDS),
        'host': lambda: r.choice(SVCS).split()[-1] + r.choice(['', '-svc', '.default.svc.cluster.local', '.internal', '.example.com']), 'user': lambda: r.choice(['app', 'postgres', 'admin', 'root', 'svc', w()]),
        'path': lambda: r.choice(PATHS), 'ENV': lambda: r.choice(ENVS + [w().upper() + '_' + r.choice(['URL', 'TOKEN', 'HOST', 'ID'])]), 'svc': lambda: r.choice(SVCS), 'hex': lambda: '%012x' % r.getrandbits(48)}
    t = t.replace('{{', '\x00').replace('}}', '\x01')
    return re.sub(r'\{(\w+)\}', lambda m: vals[m[1]](), t).replace('\x00', '{').replace('\x01', '}')

INFO = ['Starting {w} service', 'Loading configuration', 'Connecting to {svc}', 'Listening on port {port}', 'Using database {w}', 'worker {n} booted', 'Running migrations', 'GET /{w} 200 {n}ms', 'Reading {path}',
        'TLS enabled', 'memory limit {n}Mi', 'authenticated user {user}', 'Initializing module {mod}', 'checking permissions', 'cache warm', 'version {n}.{n}.{n}', 'environment: production', 'config ok', 'retry {n}', 'npm start', '> node server.js', 'opening file {path}']
def trace(kind, r):
    k, w = r.randint(1, 12), lambda: r.choice(WORDS)
    if kind == 'node': return [f'    at {w()}.{w()} (/app/node_modules/{r.choice(MODS)}/lib/{w()}.js:{r.randint(1,900)}:{r.randint(1,80)})' for _ in range(k)] + [f'    at node:internal/main/run_main_module:{r.randint(10,50)}:{r.randint(10,50)}']
    if kind == 'java': return [f'\tat com.{w()}.{w().title()}.{w()}({w().title()}.java:{r.randint(1,900)})' for _ in range(k)] + ['\tat java.base/java.lang.Thread.run(Thread.java:1583)']
    if kind == 'go': return ['', 'goroutine 1 [running]:', 'main.main()', f'\t/app/main.go:{r.randint(1,300)} +0x{r.getrandbits(8):x}', 'exit status 2']
    if kind == 'ruby': return [f"\tfrom /usr/lib/ruby/{w()}.rb:{r.randint(1,900)}:in `{w()}'" for _ in range(k)]
    return []
def pytrace(r):
    out = ['Traceback (most recent call last):']
    for _ in range(r.randint(1, 6)): out += [f'  File "/app/{r.choice(WORDS)}.py", line {r.randint(1,900)}, in {r.choice(WORDS)}', f'    {r.choice(WORDS)} = {r.choice(WORDS)}({r.choice(WORDS)})']
    return out
def prefix(r):
    ts = f'2026-{r.randint(1,12):02}-{r.randint(1,28):02}T{r.randint(0,23):02}:{r.randint(0,59):02}:{r.randint(0,59):02}'
    lv = r.choice(['ERROR', 'error', 'FATAL', 'CRITICAL', 'E'])
    return r.choice([lambda m, l: m] * 4 + [lambda m, l: f'{ts}Z {l or lv} {m}', lambda m, l: f'[{ts}] [{l or lv}] {m}', lambda m, l: f'{l or lv}: {m}', lambda m, l: json.dumps({'time': ts, 'level': (l or lv).lower(), 'msg': m})])

def make(label, template, r, split_info=INFO):
    msg, p = fill(template, r), prefix(r)
    lines = [p(fill(r.choice(split_info), r), 'INFO') for _ in range(r.choice([0, 0, 1, 2, 3, 5, 8]))]
    kind = r.choice(['none', 'none', 'none', 'node', 'java', 'go', 'ruby', 'py'])
    if label == 'unknown' and r.random() < .7: kind = 'none'
    if kind == 'py': lines += pytrace(r)
    lines.append(p(msg, None if label != 'unknown' else r.choice(['INFO', None])) if kind != 'py' else msg)
    lines += trace(kind, r)
    if kind == 'node' and r.random() < .5: lines += ['', 'Node.js v' + str(r.choice([18, 20, 22, 24])) + '.1.0']
    if r.random() < .15: lines += [r.choice(['exit status 1', 'Exiting', 'npm ERR! code ELIFECYCLE', 'command terminated with exit code 1', 'shutting down'])]
    return '\n'.join(lines[-40:])

def build(seed=7, per_class=(4000, 500, 700)):
    """Return {split: [(text, label)]}. About 60/20/20 of the templates of each class."""
    r = random.Random(seed); out = {'train': [], 'val': [], 'test': []}
    for label in LABELS:
        ts = T[label].split('\n'); r.shuffle(ts); n = len(ts); a, b = int(n * .6), int(n * .8)
        for split, part, count in zip(out, (ts[:a], ts[a:b], ts[b:]), per_class):
            out[split] += [(make(label, part[i % len(part)], r), label) for i in range(count)]
    for v in out.values(): r.shuffle(v)
    return out

if __name__ == '__main__':
    d = build(); print({k: len(v) for k, v in d.items()}, len(LABELS), 'classes', sum(len(v.split('\n')) for v in T.values()), 'templates')
    print(d['train'][0], d['test'][1], sep='\n---\n')
