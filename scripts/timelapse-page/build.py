#!/usr/bin/env python3
"""Fill template.html with the numbers of one timelapse run: build.py <run-dir> <video.mp4> <out-dir>."""
import json, os, re, shutil, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
from datetime import datetime

run_dir, video, out = sys.argv[1], sys.argv[2], sys.argv[3]
# One picture every TL_INTERVAL s of real time, played at TL_FPS: the long runs use --interval 1 (x60).
INTERVAL, FPS, TITLE = float(os.environ.get('TL_INTERVAL', '0.5')), int(os.environ.get('TL_FPS', '60')), 3.5
SPEED = round(FPS * INTERVAL)

prog = json.load(open(os.path.join(run_dir, 'progress.json')))
logs = sorted(os.listdir(os.path.join(run_dir, 'logs')))
recs = [json.loads(l) for l in open(os.path.join(run_dir, 'logs', logs[-1])) if l.strip()]
ts = lambda r: datetime.fromisoformat(r['ts'].replace('Z', '+00:00')).timestamp()
start = ts(next(r for r in recs if r.get('kind') == 'run_start'))
# A run cut off from outside (the machine restarted) has no run_end: it ends at its last record.
run_end = next((r for r in recs if r.get('kind') == 'run_end'), None)
end = ts(run_end) if run_end else ts(recs[-1])

TITLES = {}
for line in open(os.path.join(HERE, 'titles.txt')):
    k, v = line.rstrip('\n').split('\t')
    TITLES[k] = v

turns = [r for r in recs if r.get('type') == 'turn']
calls_ok = sum(1 for t in turns for c in (t.get('skillCalls') or []) if c.get('ok'))
calls_failed = sum(1 for t in turns for c in (t.get('skillCalls') or []) if not c.get('ok'))
saved = sum(1 for r in recs if r.get('kind') == 'skill_saved')
reflexes = sum(1 for r in recs if r.get('kind') == 'reflex' and r.get('note'))
milestones = [{'id': c['id'], 'title': TITLES.get(c['id'], c['id']), 'at': round(datetime.fromisoformat(c['at'].replace('Z', '+00:00')).timestamp() - start, 1),
               **({'late': True} if c.get('afterSetAside') else {})}
              for c in prog['completed']]
dur = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video]).decode().strip())
tl = open(sys.argv[4]).read() if len(sys.argv) > 4 else ''
m = re.search(r'starting at \((-?\d+), (-?\d+), (-?\d+)\)', tl)
# No console log (lost with the machine): where the first turn stood.
if not m and turns:
    m = re.search(r'Position: x=(-?\d+)\S* y=(-?\d+)\S* z=(-?\d+)', turns[0].get('snapshot', ''))
data = {
    'speed': SPEED, 'interval': INTERVAL, 'fps': FPS, 'titleSeconds': TITLE,
    'realSeconds': round(end - start, 1), 'videoSeconds': round(dur, 1),
    'milestones': milestones, 'turns': len(turns), 'deaths': prog['stats']['deaths'],
    'skillsSaved': saved, 'skillCalls': calls_ok + calls_failed, 'skillCallsOk': calls_ok, 'reflexes': reflexes,
    'mc': '26.1', 'start': f'x {m.group(1)}, z {m.group(3)}' if m else 'a forest',
    'date': datetime.fromtimestamp(start).strftime('%-d %B %Y'), 'scripted': True,
    'command': os.environ.get('TL_COMMAND', 'npm run timelapse -- --day --until water_bucket'),
}
# What the run was set to reach, and how it ended.
order = list(TITLES)
until = os.environ.get('TL_UNTIL', 'water_bucket')
if run_end is None:
    run_end = {'outcome': {'reason': os.environ.get('TL_ENDED', 'cut off'), 'turns': len(turns)}}
done_ids = {c['id'] for c in prog['completed']}
# Milestones can be set aside (a bed with no sheep about) and done later, or never: the run is as far
# as the furthest one done, and was working on the first one not done after it.
furthest = max((order.index(i) for i in done_ids if i in order), default=-1)
data.update({
    'furthest': TITLES[order[furthest]] if furthest >= 0 else None,
    # Set aside on the way (runs that record it); otherwise anything before the furthest not done.
    'skipped': [TITLES[k] for k in order[:max(furthest, 0)] if k not in done_ids and ('setAside' not in prog or k in prog['setAside'])],
    'until': TITLES[until], 'untilCount': order.index(until) + 1, 'curriculumCount': len(order),
    'ended': run_end['outcome']['reason'], 'maxTurns': run_end['outcome']['turns'],
    'stuckOn': next((TITLES[k] for k in order[furthest + 1:order.index(until) + 1] if k not in done_ids), None),
    'note': os.environ.get('TL_NOTE', ''),
    'caveat': os.environ.get('TL_CAVEAT', ''),
})
os.makedirs(out, exist_ok=True)
html = open(os.path.join(HERE, 'template.html')).read().replace('__DATA__', json.dumps(data, indent=1))
open(os.path.join(out, 'index.html'), 'w').write(html)
if os.path.abspath(video) != os.path.abspath(os.path.join(out, 'timelapse.mp4')):
    shutil.copyfile(video, os.path.join(out, 'timelapse.mp4'))
# The picture shown before the video plays: TL_POSTER seconds in (default: a third of the way).
at = float(os.environ.get('TL_POSTER', dur / 3))
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(at), '-i', video, '-frames:v', '1', '-q:v', '4', os.path.join(out, 'poster.jpg')], check=True)
print(json.dumps({k: v for k, v in data.items() if k != 'milestones'}, indent=1))
for x in milestones:
    print(x)
