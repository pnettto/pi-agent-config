// Executed only by VM.exec: never inspect or signal host processes.
// Pin listener identities with pidfds so PID reuse cannot kill a new process.
export const KILL_APP_SCRIPT = String.raw`
import glob, json, os, signal, sys, time

port = int(sys.argv[1])
def listeners():
    inodes = set()
    for table in ('/proc/net/tcp', '/proc/net/tcp6'):
        with open(table) as f:
            for line in list(f)[1:]:
                fields = line.split()
                if fields[3] == '0A' and int(fields[1].rsplit(':', 1)[1], 16) == port:
                    inodes.add('socket:[' + fields[9] + ']')
    return inodes

inodes = listeners()
handles = []
try:
    for directory in (glob.glob('/proc/[0-9]*') if inodes else []):
        pid = int(directory.rsplit('/', 1)[1])
        try:
            # Open before examining FDs: the pinned process must own the socket.
            fd = os.pidfd_open(pid)
        except ProcessLookupError:
            continue
        owns = False
        for path in glob.glob(directory + '/fd/*'):
            try:
                if os.readlink(path) in inodes:
                    owns = True
                    break
            except FileNotFoundError:
                continue
        if owns:
            if pid in (1, os.getpid()):
                os.close(fd)
                raise RuntimeError('Refusing to stop a VM control process')
            handles.append((pid, fd))
        else:
            os.close(fd)
    if inodes and not handles:
        raise RuntimeError('Cannot identify the guest listener process; no signals sent')
    def send(fd, sig):
        try:
            signal.pidfd_send_signal(fd, sig)
        except ProcessLookupError:
            pass
    def alive(fd):
        import select
        return not select.select([fd], [], [], 0)[0]
    for pid, fd in handles:
        send(fd, signal.SIGTERM)
    deadline = time.monotonic() + 2
    while any(alive(fd) for pid, fd in handles) and time.monotonic() < deadline:
        time.sleep(.05)
    for pid, fd in handles:
        if alive(fd):
            send(fd, signal.SIGKILL)
    deadline = time.monotonic() + 1
    while (any(alive(fd) for pid, fd in handles) or listeners()) and time.monotonic() < deadline:
        time.sleep(.05)
    if any(alive(fd) for pid, fd in handles) or listeners():
        raise RuntimeError('Guest listener did not stop or was restarted by a supervisor; browser access remains closed')
    print(json.dumps({'pids': [pid for pid, fd in handles], 'stopped': True}))
finally:
    for pid, fd in handles:
        os.close(fd)
`;
