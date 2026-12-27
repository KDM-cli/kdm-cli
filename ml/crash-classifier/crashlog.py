"""Turn a log tail into features, and run the small exported model. NumPy only, easy to port to TypeScript."""
import functools, re
import numpy as np

RAW_TAIL = 100
ANSI = re.compile(r'\x1b\[[\d;]*m')
PIPE = re.compile(r'^\s*[\w.-]+\s*\|\s')
STACK = re.compile(r'''^\s*(at\s|File "|\.\.\.\s?\d* ?(more|common)|from\s\S+:\d|goroutine \d|\S+\.go:\d+|\S+\(.*\)$|\d+: 0x|[~^\s]+$|[{}\[\]()\s,;]*$|Node\.js v|Traceback|The above exception|During handling|errno:|syscall:|requireStack)''')
ERR = re.compile(r'''err|fail|fatal|panic|exception|denied|refused|not (found|set|defined|permitted|a function|allowed)|cannot|can't|could ?n[o']t|unable|killed|no such|invalid|missing|undefined|unbound|required|in use|no space|full|emerg|unexpected|unknown|crit|expired|timed? ?out|unauthori|forbidden|does ?n[o']t|not exist|abort|segmentation|memory|certificate|must|null|nil\b''', re.I)
CODES = re.compile(r"^\s*code: '(E?[A-Z_]+)'")

def key_lines(text, tail=40):
    """Drop stack frames first, so a long native stack cannot hide the message. Then keep the last 12 error lines."""
    lines = [PIPE.sub('', ANSI.sub('', l))[:400] for l in text.split('\n')[-RAW_TAIL:]]
    lines = [l for l in lines if l.strip() and not STACK.match(l)][-tail:]
    bad = [l for l in lines if ERR.search(l)]
    return (bad or lines)[-12:], bool(bad)

def tokens(line):
    line = re.sub(r'([a-z])([A-Z])', r'\1 \2', line)
    return re.findall(r'[a-z]+|\d+|[#$]', re.sub(r'\d+', '0', line.lower()))

@functools.lru_cache(None)
def fnv(s):
    h = 2166136261
    for b in s.encode(): h = ((h ^ b) * 16777619) & 0xffffffff
    return h

# The hand-written rules. They are the baseline, and which rule matched is also an input to the model.
RULES = [(l, re.compile(p, re.I)) for l, p in [
    ('port_in_use', r'EADDRINUSE|address (is )?already in use|port \d+ (was|is) already'),
    ('disk_full', r'ENOSPC|no space left|disk (is )?full|quota exceeded'),
    ('out_of_memory', r'out of ?memory|OutOfMemory|MemoryError|heap limit|bad_alloc|cannot allocate memory'),
    ('tls_error', r'certificate|x509|SSLHandshake|SSLError|\btls:'),
    ('auth_failed', r'authentication failed|access denied for user|\b401\b|\b403\b|unauthorized|forbidden|invalid (token|credentials|password)|WRONGPASS|NOAUTH'),
    ('dependency_unreachable', r'ECONNREFUSED|connection refused|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|no such host|UnknownHost|name or service not known|could not resolve host|connection timed out'),
    ('database_schema', r'relation .* does not exist|no such (table|column)|unknown (column|database)|table .* doesn.t exist|migration'),
    ('missing_module', r'ModuleNotFound|ImportError|cannot find (module|package)|ClassNotFound|NoClassDefFound|cannot load such file|shared librar'),
    ('bad_command', r'command not found|executable file not found|exec format error|missing script'),
    ('permission_denied', r'EACCES|EPERM|permission denied|operation not permitted|read-only file system|AccessDenied'),
    ('missing_file', r'ENOENT|no such file|FileNotFound|NoSuchFile'),
    ('missing_env', r'environment variable|unbound variable|KeyError: .[A-Z_]+|[A-Z]+_[A-Z_]+ (is )?(not set|required|missing|not defined)'),
    ('invalid_config', r'JSONDecodeError|JSON at position|yaml|unknown directive|invalid literal|NumberFormat|parse error|unrecognized arguments'),
    ('app_bug', r'TypeError|ReferenceError|NullPointer|AttributeError|IndexError|nil pointer|index out of range|NoMethodError|segmentation fault|ZeroDivision|panic:'),
]]
def rule(text): return next((l for l, p in RULES if p.search(text)), 'unknown')

STOP = {'0', 't', 'z', 'utc', 'time', 'level', 'msg', 'ts', 'logger', 'info', 'error', 'err', 'fatal', 'main'}
def grams(text, chars=True, tail=40, rules=True):
    """Feature -> weight. A feature seen on the last error lines counts more than one far above."""
    out, (lines, bad) = {}, key_lines(text, tail)
    for age, line in enumerate(reversed(lines)):
        w, ws = (1.0 if age < 3 else .6), [x for x in tokens(line) if x not in STOP]
        fs = ['w:' + a for a in ws] + [f'p:{a} {b}' for a, b in zip(ws, ws[1:])] + [f't:{a} {b} {c}' for a, b, c in zip(ws, ws[1:], ws[2:])]
        if chars: fs += [f'c:{a[i:i+5]}' for a in ws if len(a) > 6 for i in range(len(a) - 4)]
        for f in fs: out[f] = max(out.get(f, 0), w)
    if not bad: out['no-error-line'] = 1.0
    if rules:
        for l, p in RULES:
            if any(p.search(x) for x in lines): out['rule:' + l] = 1.5
    return out

def vector(text, dim, chars=True, tail=40, rules=True):
    return hashed(grams(text, chars, tail, rules), dim)

def hashed(g, dim):
    v = {}
    for f, w in g.items(): k = fnv(f) % dim; v[k] = max(v.get(k, 0), w)
    n = sum(w * w for w in v.values()) ** .5 or 1
    return {k: w / n for k, w in v.items()}

class Model:
    def __init__(self, path):
        z = np.load(path); self.labels, self.dim = [str(x) for x in z['labels']], int(z['dim'])
        self.w, self.b, self.t, self.cut = z['w'].astype(np.float32) * z['scale'], z['b'], float(z['temperature']), float(z['threshold'])
        self.chars, self.rules = bool(z['chars']), bool(z['rules'])
    def predict(self, text, tail=40):
        v = vector(text, self.dim, self.chars, tail, self.rules); k = np.fromiter(v, int, len(v)); x = np.fromiter(v.values(), np.float32, len(v))
        s = (x @ self.w[k] + self.b) * self.t; p = np.exp(s - s.max()); p /= p.sum(); i = int(p.argmax())
        return self.labels[i], float(p[i])
