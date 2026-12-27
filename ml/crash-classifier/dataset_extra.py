"""Version 2 data: more error wordings, realistic log framing, and many "no clear cause" lines."""
import random, re
from dataset import T, LABELS, fill, trace, pytrace, INFO, WORDS

EXTRA = {
'dependency_unreachable': '''dial tcp {ip}:{port}: i/o timeout
dial unix /var/run/{w}.sock: connect: connection refused
httpx.ConnectError: All connection attempts failed
ConnectionResetError: [Errno 104] Connection reset by peer
pymongo.errors.ServerSelectionTimeoutError: {host}:{port}: [Errno 111] Connection refused
sqlalchemy.exc.OperationalError: (psycopg2.OperationalError) could not connect to server: Connection refused
Error: P1001: Can't reach database server at `{host}:{port}`
Error: read ECONNRESET
Error: connect ETIMEDOUT
failed to connect to `host={host} user={user} database={w}`: dial error
nats: no servers available for connection
org.apache.kafka.common.errors.TimeoutException: Timed out waiting for a node assignment.
java.net.SocketTimeoutException: connect timed out
java.net.NoRouteToHostException: No route to host
io.lettuce.core.RedisConnectionException: Unable to connect to {host}:{port}
Error: Redis connection to {host}:{port} failed - connect ECONNREFUSED {ip}:{port}
Failed to list *v1.Service: Get "https://{ip}:443/api/v1/services": dial tcp {ip}:443: i/o timeout
AMQPConnectionError: Connection to {host} failed
elasticsearch.exceptions.ConnectionError: Failed to establish a new connection: [Errno 111] Connection refused
urlopen error [Errno -2] Name or service not known
Temporary failure in name resolution
socket.gaierror: [Errno 8] nodename nor servname provided, or not known
SQLSTATE[HY000] [2002] Connection refused
SQLSTATE[HY000] [2002] php_network_getaddresses: getaddrinfo failed
could not connect to {svc}: timeout expired
{svc} is unavailable - giving up''',
'auth_failed': '''fe_sendauth: no password supplied
error: password authentication failed for user "{user}"
SQLSTATE[HY000] [1045] Access denied for user '{user}'@'{ip}'
{w} is forbidden: User "system:serviceaccount:{w}:default" cannot list resource "{w}" in API group ""
Error: P1000: Authentication failed against database server
AccessDenied: User is not authorized to perform: s3:GetObject
ExpiredToken: The security token included in the request is expired
Unable to locate credentials. You can configure credentials by running "aws configure".
google.auth.exceptions.DefaultCredentialsError: Could not automatically determine credentials
pq: password authentication failed for user "{user}"
no pg_hba.conf entry for host "{ip}", user "{user}", database "{w}", no encryption
SCRAM authentication requires libpq version 10 or above
OAuth token request failed: invalid_grant
the server has asked for the client to provide credentials
openai.AuthenticationError: Error code: 401 - invalid api key
permission denied while validating token for {user}: token expired
Error: bad auth : authentication failed
vault: permission denied, invalid role or secret ID''',
'port_in_use': '''failed to create listener: failed to listen on 127.0.0.1:{port}: bind: address already in use
Port {port} is already allocated
Error: Port {port} is already in use
ERROR: [Errno 98] error while attempting to bind on address ('0.0.0.0', {port}): address already in use
org.springframework.boot.web.server.PortInUseException: Port {port} is already in use
java.io.IOException: Failed to bind to address 0.0.0.0/0.0.0.0:{port}
panic: listen tcp :{port}: bind: address already in use
Error starting userland proxy: listen tcp4 0.0.0.0:{port}: bind: address already in use
Failed to start server: address already in use (os error 98)
nginx: [emerg] still could not bind()
System.IO.IOException: Failed to bind to address http://[::]:{port}: address already in use.
is another process already running on port {port}?''',
'permission_denied': '''PHP Fatal error: Uncaught Exception: mkdir(): Permission denied
could not open log file "{path}": Permission denied
rm: cannot remove '{path}': Permission denied
chown: {path}: Permission denied
can't create {path}: Permission denied
Error starting server: Permission denied: ('0.0.0.0', 80)
fopen({path}): failed to open stream: Permission denied
system library::Permission denied:calling fopen({path}, r)
java.nio.file.FileSystemException: {path}: Operation not permitted
open {path}: read-only file system
Error: EACCES: permission denied, mkdir '{path}'
Error: listen EACCES: permission denied 0.0.0.0:80
Permission denied (os error 13)
failed to create directory {path}: permission denied
cp: cannot create regular file '{path}': Permission denied
{path} is not writable by user {n}
setgid: Operation not permitted
error: failed switching to "{user}": operation not permitted
data directory "{path}" has wrong ownership
iptables: Permission denied (you must be root)''',
'missing_file': '''unable to read {path}: open {path}: no such file or directory
source: {path}: file not found
Error: ENOENT: no such file or directory, scandir '{path}'
Error: ENOENT: no such file or directory, stat '{path}'
fopen({path}): failed to open stream: No such file or directory
PHP Fatal error: require(): Failed opening required '{path}'
line {n}: {path}: No such file or directory
nginx: [emerg] BIO_new_file("{path}") failed: No such file or directory
No such file or directory (os error 2): {path}
System.IO.FileNotFoundException: Could not find file '{path}'.
npm ERR! enoent ENOENT: no such file or directory, open '/app/package.json'
could not load env file {path}: file does not exist
shutil.Error: [Errno 2] No such file or directory: '{path}'
cannot access '{path}': No such file or directory
ERROR: Could not open requirements file: [Errno 2] No such file or directory: 'requirements.txt'
Can't open {path} for reading, No such file or directory
error loading config from {path}: file not found
Error: Could not find {path} in the working directory''',
'missing_env': '''[ERROR] Missing required environment variable: {ENV}
error: missing {ENV} and {ENV} environment variables
Error: {ENV} environment variable is required
{ENV} must be provided
Missing env var {ENV}
pydantic_core.ValidationError: {ENV} Field required [type=missing, input_value={{}}]
The {ENV} variable is not set. Defaulting to a blank string.
Error: Invalid environment variables: {{ {ENV}: [ 'Required' ] }}
Error validating datasource: the URL must start with the protocol, Environment variable not found: {ENV}
fatal: {ENV} not configured
ERROR: {ENV} must be set and non-empty
Undefined environment variable "{ENV}"
Did you forget to set {ENV}?
envconfig: required key {ENV} missing value
The SECRET_KEY setting must not be empty, set {ENV}''',
'missing_module': '''Failed to load plugin '{w}': No module named '{w}.{w}'
error: Cannot find package '{mod}' from '/app/src/index.ts'
Error loading shared library lib{mod}.so.{n}: No such file or directory
ImportError: cannot import name '{w}' from '{w}.{w}' (/app/{w}/{w}.py)
Error: Cannot find module '{mod}/dist/{w}'
libc.so.6: version `GLIBC_2.{n}' not found
Error relocating /usr/lib/lib{mod}.so: symbol not found
MODULE_NOT_FOUND requireStack: [ '/app/index.js' ]
dlopen() "/usr/lib/nginx/modules/{w}.so" failed: cannot open shared object file
django.core.exceptions.ImproperlyConfigured: Error loading psycopg2 or psycopg module
pkg_resources.DistributionNotFound: The '{mod}' distribution was not found and is required by the application
java.lang.NoClassDefFoundError: Could not initialize class com.{w}.{W}
bundler: failed to load command: could not find {mod}-{n}.0.0 in any of the sources
PHP Fatal error: Uncaught Error: Failed opening required 'vendor/autoload.php'
Error: Could not locate the bindings file. Tried: /app/node_modules/{mod}/build/{mod}.node
You must install or update .NET to run this application. Framework: 'Microsoft.NETCore.App' was not found
Something went wrong installing the "{mod}" module, could not load the "{mod}" module using the linux-x64 runtime''',
'out_of_memory': '''OOMKilled
Last state terminated with reason OOMKilled exit code 137
signal: killed (out of memory)
FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
FATAL: could not map anonymous shared memory: Cannot allocate memory
java.lang.OutOfMemoryError: unable to create native thread
java.lang.OutOfMemoryError: Direct buffer memory
Terminating due to java.lang.OutOfMemoryError: Java heap space
OSError: [Errno 12] Cannot allocate memory
mmap: cannot allocate memory
System.OutOfMemoryException: Exception of type 'System.OutOfMemoryException' was thrown.
Container killed on request. Exit code is 137, memory limit reached
worker terminated by signal 9 (SIGKILL), likely due to memory pressure
There is insufficient memory for the Java Runtime Environment to continue.
Command was killed with SIGKILL (Forced termination): heap out of memory''',
'disk_full': '''write failed (No space left on device)
{path}: write failed, filesystem is full
no space left on device (os error 28)
could not create lock file "postmaster.pid": No space left on device
PANIC: could not write to file "pg_wal/xlogtemp.{n}": No space left on device
failed to write layer: no space left on device
kafka.common.KafkaStorageException: Error while writing to checkpoint file, No space left on device
MISCONF Errors writing to the AOF file: No space left on device
rsync: write failed on "{path}": No space left on device (28)
Low disk space on {path}: only {n} bytes free, shutting down
mkdir: cannot create directory '{path}': No space left on device
Not enough disk space available: {n} MB required''',
'tls_error': '''write EPROTO {hex}:error:SSL routines:ssl3_get_record:wrong version number
Error: unable to get local issuer certificate
UNABLE_TO_VERIFY_LEAF_SIGNATURE
DEPTH_ZERO_SELF_SIGNED_CERT
tls: failed to verify certificate: x509: certificate signed by unknown authority
x509: cannot validate certificate for {ip} because it doesn't contain any IP SANs
http: TLS handshake error from {ip}:{port}: remote error: tls: unknown certificate authority
requests.exceptions.SSLError: HTTPSConnectionPool(host='{host}', port=443): Max retries exceeded, certificate verify failed
javax.net.ssl.SSLException: Unrecognized SSL message, plaintext connection?
curl: (35) OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to {host}
SSL routines::unsupported protocol
nginx: [emerg] cannot load certificate "{path}": PEM_read_bio_X509_AUX() failed
rustls: invalid peer certificate: UnknownIssuer
tls: first record does not look like a TLS handshake
ssl.SSLError: [SSL] PEM lib (_ssl.c:{n})
java.security.cert.CertificateExpiredException: NotAfter''',
'database_schema': '''asyncpg.exceptions.UndefinedTableError: relation "{w}" does not exist
sqlite3.OperationalError: no such column: {w}.{w}
The table `public.{w}` does not exist in the current database.
sqlalchemy.exc.ProgrammingError: (psycopg2.errors.UndefinedColumn) column {w}.{w} does not exist
SQLSTATE[42S02]: Base table or view not found: 1146 Table '{w}.{w}' doesn't exist
running db migrations: error executing migration {n}_{w}.sql
Error 1146 (42S02): Table '{w}.{w}' doesn't exist
org.hibernate.tool.schema.spi.SchemaManagementException: Schema-validation: missing table [{w}]
FlywayException: Found non-empty schema(s) "public" but no schema history table
pq: column "{w}" of relation "{w}" does not exist
KeyError: migration {hex} not found in revision history
migration failed: column "{w}" already exists
error: type "{w}" does not exist in schema
no such table: {w}_{w}
database "{w}" not found, run the migrations first
SQLSTATE[42703]: Undefined column''',
'invalid_config': '''command {w} error: field not found, node: {w}
ValidationError: 1 validation error for {W}Config
Input should be a valid integer, unable to parse string as an integer [type=int_parsing, input_value='', input_type=str]
Error parsing config file: {w}
level=error msg="Error loading config" err="yaml: unmarshal errors: line {n}: field {w} not found in type config.plain"
error: The datasource property `{w}` is no longer supported in schema files.
nginx: [emerg] unexpected "}}" in {path}:{n}
nginx: [emerg] invalid parameter "{w}" in {path}:{n}
FATAL: configuration file "{path}" contains errors
unrecognized configuration parameter "{w}"
toml: line {n}: expected key separator '='
Error: Invalid URL
java.lang.IllegalArgumentException: Could not resolve placeholder, invalid property {w}
org.springframework.boot.context.properties.ConfigurationPropertiesBindException: Error creating bean, could not bind properties
configuration error: unsupported value {w} for option {w}
Failed to create registry: Invalid scheme: {w}
Unknown option: {w}
invalid configuration: {w} must be one of {w}, {w}
json: cannot unmarshal string into Go struct field Config.{w} of type int
Missing 'driver' field in {w} section of configuration
error parsing {path}: did not find expected node content
*** FATAL CONFIG FILE ERROR *** Bad directive''',
'bad_command': '''exec /usr/local/bin/{w}: exec format error
sudo: {w}: command not found
exec /docker-entrypoint.sh: no such file or directory
exec: line {n}: {w}: not found
OCI runtime create failed: exec: "{w}": executable file not found in $PATH: unknown
runc create failed: unable to start container process: exec: "{w}": stat {w}: no such file or directory
exec: "{path}": permission denied: unknown, entrypoint cannot be started
sh: 1: {w}: not found
error: script "{w}" not found
npm error Missing script: "{w}"
{path}: line {n}: {w}: command not found
/usr/bin/env: 'bash\\r': No such file or directory
qemu-x86_64: Could not open '/lib64/ld-linux-x86-64.so.2': No such file or directory
exec user process caused "exec format error"''',
'app_bug': '''TypeError: Cannot read property '{w}' of undefined
TypeError: Cannot read property '{w}' of null
TypeError: {w}.{w} is not a constructor
TypeError: 'NoneType' object is not subscriptable
AttributeError: module '{w}' has no attribute '{w}'
AttributeError: '{W}' object has no attribute '{w}'
java.util.NoSuchElementException: No value present
java.lang.UnsupportedOperationException: {w}
java.util.ConcurrentModificationException
Unhandled exception. System.InvalidOperationException: Sequence contains no elements
signal SIGSEGV: segmentation violation code=0x1 addr=0x0
panic: interface conversion: interface {{}} is nil, not string
panic: close of closed channel
fatal error: concurrent map writes
ReferenceError: Cannot access '{w}' before initialization
SyntaxError: Unexpected token 'export'
SyntaxError: invalid syntax
SyntaxError: '(' was never closed
SyntaxError: unterminated string literal (detected at line {n})
SyntaxError: expected ':'
SyntaxError: Invalid or unexpected token
SyntaxError: missing ) after argument list
SyntaxError: Identifier '{w}' has already been declared
PHP Parse error: syntax error, unexpected token ";" in /app/{w}.php on line {n}
TabError: inconsistent use of tabs and spaces in indentation
IndentationError: unexpected indent
IndexError: tuple index out of range
RuntimeError: dictionary changed size during iteration
thread 'main' panicked at src/{w}.rs:{n}: index out of bounds: the len is {n} but the index is {n}
ArgumentError (wrong number of arguments (given {n}, expected {n}))
RuntimeError: this event loop is already running
PHP Fatal error: Uncaught Error: Call to a member function {w}() on null''',
'unknown': '''panic: {w} service internal error
Task failed {n}
fetch failed
Error: Process exited with code {n}
Error: Request failed with status code 500
error: timed out waiting for the condition
Could not find a {w} node.
Installation failed. Rolling back changes.
{w} exited unexpectedly with code {n}
Error: {w} did not become available within {n} seconds.
Worker failed to boot.
Error: Sendmail exited with code {n}
FATAL: database files are incompatible with server
The NVIDIA driver on your system is too old (found version {n}).
java.lang.RuntimeException: Expected the service {W} [FAILED] to be RUNNING
Manager exited with error
Failed to start API server
context canceled
database is locked
Back-off restarting failed container
Unhandled 'error' event
{w} failed to register after {n} attempts.
client version 1.{n} is too old. Minimum supported API version is 1.{n}
could not access directory "{path}": Input/output error
WARNING Memory overcommit must be enabled! Without it, a background save may fail under low memory condition.
deprecated {w}: please update to version {n}
npm warn deprecated {w}@{n}.0.0: no longer supported
npm ERR! code ELIFECYCLE
[error] Shutting down: Master
Error: {w} is already owned by process {n}
retry {n} of {n} failed, trying again
rate limit exceeded for {w}
upstream returned 502 Bad Gateway
gRPC server stopped
received signal 15; terminating.
Error: The operation was aborted
startup probe failed, stopping
leader election lost
problem running manager
failed to wait for {w} caches to sync
AssertionError
Reason: Error
unexpected EOF
tx serialization or deadlock error, retrying transaction
license expired for {w}
unsupported kernel version, need at least {n}.{n}
{w} is not supported on this platform
Error: checksum mismatch for {w}
lock file already exists, is another instance running?
replica set not yet initialized
cluster has no quorum
Failed to execute goal {w}
build failed with {n} errors
no matching {w} found
Pod readiness check failed
Address family not supported by protocol
{W} exited with exit status {n}
transaction aborted by {user}
session {hex} closed
{n} tests failed
request {hex} finished with status 500 in {n}ms
Exiting because of error
fatal error, exiting now
caught exception on {w} initialization
Failed to load {w}
Permission model enabled
TLS certificate loaded from {path}
authentication enabled for {svc}
connection pool ready, {n} connections to {host}:{port}
memory usage {n} MB of {n} MB
running migration {n}_{w}
module {w} initialized
port {port} opened
reading configuration file {path}
environment variable {ENV} loaded
certificate valid for {n} days
disk check ok, {n} GB free
connection from {ip}:{port} closed
0 errors found''',
}
BENIGN_ERRORS = ['npm ERR! code ELIFECYCLE', 'npm ERR! errno 1', 'error Command failed with exit code 1.', 'exit status 1', 'Error: Process completed with exit code 1.', 'Shutting down', 'Exiting', 'container exited with code 1',
    'Failed to start application', 'Startup failed', 'Unhandled exception', 'fatal: startup aborted', 'Back-off restarting failed container', 'info Visit https://yarnpkg.com for documentation about this command.', '[Error] Worker failed to boot.']

def frame(r):
    """One log style per container, applied to every message."""
    ts = f'2026-{r.randint(1,12):02}-{r.randint(1,28):02}'; clock = lambda: f'{r.randint(0,23):02}:{r.randint(0,59):02}:{r.randint(0,59):02}'; w = r.choice(WORDS)
    styles = [lambda m, e: m] * 4 + [
        lambda m, e: f'{ts}T{clock()}.{r.randint(100,999)}Z {"ERROR" if e else "INFO"} {m}',
        lambda m, e: f'time="{ts}T{clock()}Z" level={"fatal" if e else "info"} msg="{m}"',
        lambda m, e: f'{"E" if e else "I"}0{r.randint(100,999)} {clock()}.{r.randint(100000,999999)}       1 {w}.go:{r.randint(10,900)}] {m}',
        lambda m, e: '{"level":"%s","ts":%d,"logger":"%s","msg":"%s"}' % ('error' if e else 'info', 1.7e9, w, m.replace('"', '\\"')),
        lambda m, e: f'{ts} {clock()},{r.randint(100,999)} - {w} - {"ERROR" if e else "INFO"} - {m}',
        lambda m, e: f'[Nest] 1  - {clock()}   {"ERROR" if e else "LOG"} [{w.title()}Module] {m}',
        lambda m, e: f'{ts} {clock()}.{r.randint(100,999)} UTC [{r.randint(1,99)}] {"FATAL" if e else "LOG"}:  {m}',
        lambda m, e: f'[{"error" if e else "info"}] {m}', lambda m, e: f'{"Error" if e else "Info"}: {m}']
    f = r.choice(styles)
    if r.random() < .2:
        p = f'{w}-1  | '; g = f; f = lambda m, e: p + g(m, e)
    return f

def native_stack(r):
    return ['----- Native stack trace -----', ''] + [f'{i:2}: 0x{r.getrandbits(36):x} node::{r.choice(WORDS)}() [/usr/local/bin/node]' for i in range(1, r.randint(12, 45))]

def make2(label, template, r):
    f, msg = frame(r), fill(template, r); info = INFO + EXTRA['unknown'][-900:].split('\n')[1:]
    lines = [f(fill(r.choice(info), r), False) for _ in range(r.choice([0, 0, 1, 2, 4, 8, 15]))]
    kind = r.choice(['none'] * 5 + ['node', 'java', 'go', 'ruby', 'py'])
    if r.random() < .1: lines.append(f(r.choice(BENIGN_ERRORS), True))
    if kind == 'py': lines += pytrace(r)
    if r.random() < .12 and label != 'unknown': msg = r.choice(['Failed to start: ', 'startup error: ', 'caused by: ', '{w} failed: '.format(w=r.choice(WORDS)), 'Exception in thread "main" ']) + msg
    lines += [msg if kind == 'py' else f(msg, label != 'unknown' or r.random() < .6)] * r.choice([1, 1, 1, 1, 2, 3])
    lines += trace(kind, r)
    if kind == 'node' and r.random() < .6: lines += ['}', '', 'Node.js v22.1.0']
    if label == 'out_of_memory' and r.random() < .15: lines += native_stack(r)
    if r.random() < .3: lines += [f(r.choice(BENIGN_ERRORS), True)]
    if r.random() < .1: lines += [f(fill(r.choice(info), r), False)]
    return '\n'.join(l[:400] for l in lines[-100:])

def build2(per_template, seed=11):
    """[(text, label, template id)]. The id lets training keep whole templates out of a fold."""
    r, out, tid = random.Random(seed), [], 0
    for l in LABELS:
        for t in dict.fromkeys(T[l].split('\n') + EXTRA[l].split('\n')):
            out += [(make2(l, t, r), l, tid) for _ in range(per_template)]; tid += 1
    return out
