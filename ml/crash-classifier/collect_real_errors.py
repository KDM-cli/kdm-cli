"""Collect REAL error output by running small programs that fail on purpose.

This is the honest test set: the wording comes from the runtimes, not from our templates.
Everything stays on localhost and in a temporary folder.
"""
import json, os, re, shutil, socket, ssl, subprocess, sys, tempfile, threading, http.server
from pathlib import Path

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else 'real_errors.jsonl')
tmp = Path(tempfile.mkdtemp(prefix='kdm-real-'))
rows = []

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); return s.getsockname()[1]

def run(label, runtime, cmd, env=None, timeout=25):
    if not shutil.which(cmd[0]): return
    try:
        p = subprocess.run(cmd, cwd=tmp, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL,
                           env={**os.environ, 'NO_COLOR': '1', 'NODE_OPTIONS': '', **(env or {})})
    except subprocess.TimeoutExpired:
        print('timeout', label, runtime); return
    text = (p.stdout + p.stderr).strip()
    if p.returncode == 0 and label != 'unknown': print('did not fail:', label, runtime, cmd[:3]); return
    if not text: print('no output:', label, runtime); return
    # Remove this computer's paths.
    text = text.replace(str(tmp.resolve()), '/app').replace(str(tmp), '/app')
    text = re.sub(r'/Users/[^/\s]+(/[^\s:\'")]*)?/', '/usr/lib/', text)
    text = re.sub(r'/opt/homebrew/[^\s:\'")]*/|/Library/Frameworks/[^\s:\'")]*/', '/usr/lib/', text)
    rows.append({'label': label, 'runtime': runtime, 'text': '\n'.join(text.splitlines()[-40:])})

def f(name, body):
    (tmp / name).write_text(body); return name
py = lambda label, code, **k: run(label, 'python', [sys.executable, f(f'm{len(rows)}.py', code)], **k)
js = lambda label, code, **k: run(label, 'node', ['node', f(f'm{len(rows)}.js', code)], **k)
rb = lambda label, code, **k: run(label, 'ruby', ['ruby', '-e', code], **k)
pl = lambda label, code, **k: run(label, 'perl', ['perl', '-e', code], **k)
sh = lambda label, code, **k: run(label, 'shell', ['bash', '-c', code], **k)
def go(label, code, **k): run(label, 'go', ['go', 'run', f(f'g{len(rows)}.go', 'package main\n' + code)], timeout=60, **k)
def java(label, code, args=(), **k): run(label, 'java', ['java', *args, f(f'J{len(rows)}.java', code)], timeout=40, **k)

# Local servers used by the failing clients.
busy = socket.socket(); busy.bind(('127.0.0.1', 0)); busy.listen(); BUSY = busy.getsockname()[1]
CLOSED = free_port()
class Deny(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(401); self.send_header('WWW-Authenticate', 'Basic'); self.end_headers(); self.wfile.write(b'{"error":"invalid credentials"}')
    def log_message(self, *a): pass
deny = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Deny); DENY = deny.server_port
threading.Thread(target=deny.serve_forever, daemon=True).start()
subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', tmp/'k.pem', '-out', tmp/'c.pem', '-days', '2', '-subj', '/CN=other.internal'], capture_output=True)
tls = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Deny); TLS = tls.server_port
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(tmp/'c.pem', tmp/'k.pem')
class Quiet(http.server.ThreadingHTTPServer):
    def handle_error(self, *a): pass
tls.__class__ = Quiet; tls.socket = ctx.wrap_socket(tls.socket, server_side=True)
threading.Thread(target=tls.serve_forever, daemon=True).start()

# dependency_unreachable: refused connections and names that do not resolve
py('dependency_unreachable', f"import socket\nsocket.create_connection(('127.0.0.1',{CLOSED}))")
py('dependency_unreachable', f"import urllib.request\nurllib.request.urlopen('http://127.0.0.1:{CLOSED}/health')")
py('dependency_unreachable', "import socket\nsocket.create_connection(('postgres.invalid',5432))")
js('dependency_unreachable', f"require('net').connect({CLOSED},'127.0.0.1')")
js('dependency_unreachable', f"fetch('http://127.0.0.1:{CLOSED}/')")
js('dependency_unreachable', "require('net').connect(6379,'redis.invalid')")
rb('dependency_unreachable', f"require 'socket'; TCPSocket.new('127.0.0.1',{CLOSED})")
pl('dependency_unreachable', f"use IO::Socket::INET; IO::Socket::INET->new(PeerAddr=>'127.0.0.1:{CLOSED}') or die \"cannot connect to backend: $!\"")
go('dependency_unreachable', f'import ("log";"net/http")\nfunc main(){{ _,e:=http.Get("http://127.0.0.1:{CLOSED}/"); if e!=nil {{ log.Fatal(e) }} }}')
java('dependency_unreachable', f'public class A{{public static void main(String[] a)throws Exception{{new java.net.Socket("127.0.0.1",{CLOSED});}}}}')
java('dependency_unreachable', 'public class A{public static void main(String[] a)throws Exception{new java.net.Socket("mysql.invalid",3306);}}')
sh('dependency_unreachable', f'curl -sS http://127.0.0.1:{CLOSED}/ready')
sh('dependency_unreachable', 'curl -sS http://api.invalid/ready')
# auth_failed
py('auth_failed', f"import urllib.request\nurllib.request.urlopen('http://127.0.0.1:{DENY}/')")
js('auth_failed', f"fetch('http://127.0.0.1:{DENY}/').then(async r=>{{ if(!r.ok) throw new Error('Request failed with status code '+r.status+': '+await r.text()) }})")
sh('auth_failed', f'curl -sSf http://127.0.0.1:{DENY}/token')
rb('auth_failed', f"require 'open-uri'; URI.open('http://127.0.0.1:{DENY}/')")
go('auth_failed', f'import ("log";"net/http")\nfunc main(){{ r,_:=http.Get("http://127.0.0.1:{DENY}/"); if r.StatusCode!=200 {{ log.Fatalf("login: unexpected status %s", r.Status) }} }}')
# port_in_use
py('port_in_use', f"import socket\ns=socket.socket(); s.bind(('127.0.0.1',{BUSY}))")
py('port_in_use', f"import http.server\nclass S(http.server.HTTPServer): allow_reuse_address=False\nS(('127.0.0.1',{BUSY}),None)")
js('port_in_use', f"require('http').createServer().listen({BUSY},'127.0.0.1')")
rb('port_in_use', f"require 'socket'; TCPServer.new('127.0.0.1',{BUSY})")
go('port_in_use', f'import ("log";"net/http")\nfunc main(){{ log.Fatal(http.ListenAndServe("127.0.0.1:{BUSY}",nil)) }}')
java('port_in_use', f'public class A{{public static void main(String[] a)throws Exception{{new java.net.ServerSocket({BUSY},1,java.net.InetAddress.getByName("127.0.0.1"));}}}}')
# permission_denied
(tmp/'locked').mkdir(); (tmp/'locked'/'data').write_text('x'); (tmp/'noexec.sh').write_text('#!/bin/sh\necho hi\n'); (tmp/'locked').chmod(0)
py('permission_denied', "open('locked/data')")
js('permission_denied', "require('fs').readFileSync('locked/data')")
js('permission_denied', "require('fs').mkdirSync('/usr/bin/cache')")
rb('permission_denied', "File.read('locked/data')")
go('permission_denied', 'import ("log";"os")\nfunc main(){ _,e:=os.ReadFile("locked/data"); log.Fatal(e) }')
java('permission_denied', 'public class A{public static void main(String[] a)throws Exception{new java.io.FileInputStream("locked/data");}}')
sh('permission_denied', './noexec.sh'); sh('permission_denied', 'cat locked/data')
# missing_file
py('missing_file', "open('config/settings.yaml')")
js('missing_file', "require('fs').readFileSync('certs/server.key')")
rb('missing_file', "File.read('config/database.yml')")
pl('missing_file', "open(my $f,'<','settings.ini') or die \"Cannot open settings.ini: $!\"")
go('missing_file', 'import ("log";"os")\nfunc main(){ _,e:=os.Open("config.toml"); log.Fatal(e) }')
java('missing_file', 'public class A{public static void main(String[] a)throws Exception{java.nio.file.Files.readString(java.nio.file.Path.of("conf/app.properties"));}}')
sh('missing_file', 'cat /app/config.json'); run('missing_file', 'node', ['node', 'server.js']); run('missing_file', 'python', [sys.executable, 'main.py'])
# missing_env
py('missing_env', "import os\nos.environ['DATABASE_URL']")
js('missing_env', "if(!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not defined')")
rb('missing_env', "ENV.fetch('REDIS_URL')")
sh('missing_env', 'set -u; echo $API_TOKEN'); sh('missing_env', ': "${DB_HOST:?must be set}"')
go('missing_env', 'import ("log";"os")\nfunc main(){ if os.Getenv("S3_BUCKET")=="" { log.Fatal("environment variable S3_BUCKET not set") } }')
# missing_module
py('missing_module', "import flask_nothere"); py('missing_module', "from json import nothere")
js('missing_module', "require('express')"); js('missing_module', "require('./routes/users')"); js('missing_module', "import('@app/core')")
rb('missing_module', "require 'sinatra_nothere'"); pl('missing_module', "use DBI::Nothere;")
run('missing_module', 'java', ['java', 'com.example.Main']); go('missing_module', 'import "github.com/nothere/pkg"\nfunc main(){ pkg.Run() }')
# out_of_memory (each has its own small limit)
run('out_of_memory', 'node', ['node', '--max-old-space-size=20', f('oom.js', 'const a=[];while(1)a.push(new Array(1e4).fill(Math.random()))')])
java('out_of_memory', 'import java.util.*;public class A{public static void main(String[] a){List<int[]> l=new ArrayList<>();while(true)l.add(new int[1000000]);}}', args=['-Xmx32m'])
py('out_of_memory', "b=bytearray(2**62)")
js('out_of_memory', "Buffer.alloc(2**52)")
# tls_error
py('tls_error', f"import urllib.request\nurllib.request.urlopen('https://127.0.0.1:{TLS}/')")
js('tls_error', f"fetch('https://127.0.0.1:{TLS}/')"); js('tls_error', f"require('https').get('https://127.0.0.1:{TLS}/')")
sh('tls_error', f'curl -sS https://127.0.0.1:{TLS}/')
go('tls_error', f'import ("log";"net/http")\nfunc main(){{ _,e:=http.Get("https://127.0.0.1:{TLS}/"); log.Fatal(e) }}')
rb('tls_error', f"require 'open-uri'; URI.open('https://127.0.0.1:{TLS}/')")
java('tls_error', f'public class A{{public static void main(String[] a)throws Exception{{new java.net.URI("https://127.0.0.1:{TLS}/").toURL().openStream();}}}}')
# database_schema
py('database_schema', "import sqlite3\nsqlite3.connect(':memory:').execute('select * from users')")
py('database_schema', "import sqlite3\nc=sqlite3.connect(':memory:');c.execute('create table t(a)');c.execute('select email from t')")
run('database_schema', 'sqlite', ['sqlite3', ':memory:', 'insert into orders values (1)'])
js('database_schema', "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(':memory:').exec('select * from accounts')")
# invalid_config
f('bad.json', '{"port": 80,, }'); f('bad.toml', 'port = = 1\n'); f('bad.yaml', 'a: b: c\n  - x\n')
py('invalid_config', "import json\njson.load(open('bad.json'))"); py('invalid_config', "import tomllib\ntomllib.load(open('bad.toml','rb'))")
py('invalid_config', "import configparser\nconfigparser.ConfigParser().read_string('port=1')"); py('invalid_config', "import os\nport=int(os.environ['PORT'])", env={'PORT': 'http'})
js('invalid_config', "JSON.parse(require('fs').readFileSync('bad.json','utf8'))"); js('invalid_config', "require('http').createServer().listen(99999)")
rb('invalid_config', "require 'yaml'; YAML.load_file('bad.yaml')"); rb('invalid_config', "require 'json'; JSON.parse(File.read('bad.json'))")
go('invalid_config', 'import ("encoding/json";"log";"os")\nfunc main(){ b,_:=os.ReadFile("bad.json"); var v any; log.Fatal(json.Unmarshal(b,&v)) }')
# bad_command
sh('bad_command', 'gunicorn_nothere app:app'); run('bad_command', 'shell', ['sh', '-c', 'exec start-server-nothere'])
f('garbage', '\x7fELFnothing'); (tmp/'garbage').chmod(0o755); sh('bad_command', './garbage'); run('bad_command', 'shell', ['env', 'nothere-entrypoint'])
sh('bad_command', 'exec /docker-entrypoint-nothere.sh')
# app_bug
py('app_bug', "user=None\nuser.name"); py('app_bug', "[][3]"); py('app_bug', "1/0"); py('app_bug', "def f(a):pass\nf()")
js('app_bug', "const u=undefined;u.id"); js('app_bug', "config.port"); js('app_bug', "Promise.reject(new TypeError('items.map is not a function'))")
rb('app_bug', "nil.upcase"); pl('app_bug', "my $x; $x->run();")
go('app_bug', 'func main(){ var m map[string]int; m["a"]=1 }'); go('app_bug', 'type U struct{N string}\nfunc main(){ var u *U; println(u.N) }'); go('app_bug', 'import "os"\nfunc main(){ a:=os.Args; println(a[len(a)+2]) }')
java('app_bug', 'public class A{public static void main(String[] a){String s=null;s.length();}}'); java('app_bug', 'public class A{public static void main(String[] a){Object o="a";Integer i=(Integer)o;}}')
# unknown: normal output without a cause
for text in ['Server listening on port 8080', 'INFO connected to database\nINFO 0 errors, 12 checks passed', 'Received SIGTERM, shutting down gracefully\nbye',
             'npm notice New minor version of npm available!', 'Password rotation complete\nCache memory usage 41 MB', 'exiting with code 1', 'Killed', 'Error: undefined', 'worker finished']:
    run('unknown', 'shell', ['printf', '%s\n', text])

(tmp/'locked').chmod(0o700); shutil.rmtree(tmp, ignore_errors=True)
with OUT.open('w') as h:
    for r in rows: h.write(json.dumps(r) + '\n')
from collections import Counter
print(len(rows), dict(Counter(r['label'] for r in rows)), dict(Counter(r['runtime'] for r in rows)))
