# mc-llm-agent

An autonomous Minecraft player. Each turn, Claude reads a compact description of the bot's
surroundings and writes a short piece of [Mineflayer](https://github.com/PrismarineJS/mineflayer)
JavaScript; the agent runs it in a sandbox, reports what happened, and asks for the next step.
The long-term goal is to start in a fresh survival world and defeat the Ender Dragon.

![A frame from a timelapse recording: the bot in a cave, with the milestone overlay](docs/poster.jpg)

**Minecraft version: Java Edition 26.1.** That is the newest version mineflayer 4.39.0 (the current
release) supports. A 26.1 server needs **Java 25**.

## Status

This is being built in stages, each tested before the next:

| Stage | What | State |
| --- | --- | --- |
| 1 | Core loop, sandbox, base skills, Claude via subscription, logging, curriculum up to a **stone pickaxe** | done |
| 2 | Reflex layer: fight or flee mobs, hide when cornered, eat, escape lava and water, break falls, death causes and lost items, shelter during usage-limit pauses | done |
| 3 | Learned skill library: the model writes its own skills, which are saved to `skills/` once they work and found again by keyword | done |
| 4 | Full curriculum of 25 milestones up to the Ender Dragon, world memory (portals, stronghold, notes), skills for buckets, portals, eyes of ender and beds | done |
| 5 | Playing the late game like a person: a scripted plan for every milestone, fortresses and blazes (shield up), endermen, strongholds, the End (crystals, caged ones too, the dragon's head, its breath), starting over after a death, a steadier camera, ideas from Wurst | tested stage by stage; see Results (stage 5) |

All stages were tested on a real 26.1 server without calling Claude: the scripted provider
drives the same loop, sandbox and skills end to end, a scenario suite sets up fights, lava, deep
water, falls, hunger, deaths and a usage-limit pause with server commands, a curriculum test walks
all 25 milestones, and each late stage is run on its own: the bot starts at that milestone, in the
right dimension, with the kit a player would have by then (`--from` with `--give`; see Testing).
The Claude provider itself is covered by unit tests against simulated SDK output; the first real
runs with Claude are yours.

What has not been tested: a whole game played by Claude, and a whole game from a fresh world to the
dragon by the scripted stand-in (the long recorded run under Timelapse recordings is the attempt).
Stage by stage, the stand-in got through obsidian and the stronghold to the End, broke the End
crystals, caged ones included, and killed the dragon (2 of 10 dragon runs, the last two: 11 and 8 turns
from the island's edge, no deaths; then 1 of 4 more, the last with its hits held to a player's reach:
25 turns, no deaths; then, standing only right under its middle when it sits, 9 of 10 more, each in
12 to 17 turns with no deaths). From its eyes of ender on, with a fresh End, it found the stronghold,
went through and killed the dragon in 9 runs of 13 (31 to 53 turns, 21 to 32 minutes, no deaths in
those nine). In one run from a fresh world it has collected all 7 blaze rods
(recording 70, which then lost them drowning in a flooded cave on its way back for food), but not yet
12 pearls; see Results (stage 5) and the recordings for what stopped it each time. How far Claude gets on its own is the open question this project is for.

## Requirements

- Node.js 22 or newer
- Java 25 (for the Minecraft 26.1 server)
- A Claude subscription, and [Claude Code](https://code.claude.com/docs) installed for signing in

## Setup

### 1. Install

```bash
npm install
```

### 2. Minecraft server

The setup script downloads the official 26.1 server jar from Mojang (checking its SHA-1) and writes a
`server.properties` with offline mode, Easy difficulty and survival mode:

```bash
npm run setup-server -- --dir ./server
```

Read the [Minecraft EULA](https://aka.ms/MinecraftEULA). If you agree, accept it by running the
script again with `--accept-eula`, or by setting `eula=true` in `server/eula.txt`. Other options:
`--seed <seed>`, `--port <port>`, `--version <version>`.

Start the server and leave it running:

```bash
cd server && java -Xmx2G -jar server.jar nogui
```

Paper works too: put a Paper 26.1 jar in `server/` and make sure `online-mode=false`.

### 3. Sign in to Claude

The agent uses your Claude subscription through the
[Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk). Either sign in
once on this machine:

```bash
claude login
```

or, for a headless machine, create a long-lived token and put it in `.env`:

```bash
claude setup-token
```

```bash
cp .env.example .env
```

Then paste the token after `CLAUDE_CODE_OAUTH_TOKEN=` in `.env`. `.env` is in `.gitignore`.

**`ANTHROPIC_API_KEY` must not be set.** It would switch billing from your subscription to the
API, so the agent refuses to start while it (or `ANTHROPIC_AUTH_TOKEN`) is set, in your shell or in
`.env`.

## Running

```bash
npm start
```

```bash
npm start -- --viewer
```

With `--viewer`, open <http://localhost:3007> to watch the bot in your browser. The viewer library
only knows block data up to 1.21.4, so the agent translates 26.1 blocks to their 1.21.4 equivalents
on the way out; blocks newer than that show as stone or air. Add `--follow` for a camera that
follows the bot from behind, moves in front of leaves, and underground shows the bot in its tunnel
as a cutaway (rock is see-through from inside). Which of the two it does depends on what is over
the bot's head. Under rock, it goes into rock but not out the far side of it: from the air beyond a
rock fin, a trunk or the ground over a shallow tunnel, the viewer draws the face the rock turns to
the camera, and that hid the bot (in recording 31, along a ravine, half the picture was such a
face), so it stops just short of where its line of sight leaves the rock. Under the open sky it stops
in front of rock, as Minecraft's own third-person view does: in recording 32 the bot stood on the
grass at the foot of a hill, the camera sat inside the hill, and the picture was the hill's caves
seen through its rock. The switch between the two waits a second, so a bot walking under an
overhang doesn't flip it back and forth. Either way it keeps its place while it has 4 blocks of
room rather than hop to another. Without `--follow` the camera stays where the bot started
and you move it with the mouse. The chase camera moves on critically damped springs (the
SmoothDamp of game engines): it eases in and out of every turn, takes the bot's hops and steps
without bobbing, and only cuts when the bot jumps a long way at once (a respawn, a portal).
`--steady-camera` (the timelapse sets it) is for video where a frame is a second or more of play:
the live settings turned the camera up to 50 degrees between two such frames, and a bot circling a
tree trunk or zigzagging swung it to and fro from frame to frame. Steady, it follows where the bot has
gone over the last 3 seconds, turns at most 17 degrees a second and glides after it more slowly. In
a test of a bot circling a trunk, sampled once a second, the view turned at most 6.9 degrees between
frames, against 19.1 live; after a sharp turn the bot is at most 24.5 degrees off the middle of the
picture. In caves, the room behind the bot comes and goes as it walks past pockets in the rock, and
recording 36's two most back-and-forth stretches (frames 224 to 244 and 766 to 800) were the bot in
such a cave, the camera right at its back in one frame and well behind it in the next. The camera
still pulls in at once (the bot must not be hidden), but the steady one only eases back out once
there has been room for 3 seconds, and only switches to or from the bot's eyes, or back to the
spot straight behind it, after 3 seconds; in a test where the room behind the bot is 3.5 blocks one
second and the full distance the next, sampled once a second, the live camera's distance jumped by
2.2 blocks at 19 of 19 frames and the steady one's at none, and it was back out 10 s after the
room stayed. Gliding, though, the steady camera could leave the bot: recording 46's bot ran out of
the picture from a creeper, and walking into a hillside it was hidden behind the hill's face while
the camera was still out on the grass. Now, whatever the smoothing does, the point it looks at stays
within 1.5 blocks of the bot, the camera stays within 1.4 times its distance, and where the glide has
taken it somewhere the bot can't be seen from (out of the rock, behind leaves) it is pulled in along
its line to where it can. In unit tests on the steady camera: a bot falling down a shaft was 40
degrees off the middle of the picture at worst before (the picture shows 37.5 up and down) and 22
after; a bot sprinting across the picture, 31 degrees off and 20 blocks off before, 18 and 11 after;
a bot walking from the grass into a tunnel in a hill was hidden by the hill in 2 of 14 frames before
and in none after. Measured on recording 41 (each picture's sideways shift from the one before, by phase
correlation at 320x180), the view went one way and straight back, more than 4 pixels each time, at
30 of its 6728 frames; 19 of those were in the first three minutes the bot was stranded on its bridge
in the Nether (frames 5958 to 6145), where the bot itself walked a block one way and back again and
again and the camera went with it (the stranding is fixed: see findFortress).
Since recording 48 the timelapse takes two pictures a second, played at ×30 (one a second at ×60
before). Measured at 192x108, counting a frame pair as a reversal when the view goes one way 3 pixels
or more and straight back 3 or more, recording 48's whole video (64 minutes) reverses at 214 of its
8294 frame pairs (2.6%). Every second picture alone, as recordings up to 47 were shot, gives 237 of
4147 (5.7%), a little under recording 47's 6.2% and over recording 46's 5.2%. So the camera itself
moves about as steadily as before. But each step from one frame to the next is half as long, and
reversals come half as often per second of video (about 1.5 a second against 3.7). The
ground differs from run to run (caves, fights, water), so these figures are rough. From recording 73
on, the pictures carry the inventory panel, which stands still on screen like the milestone list and
the plan bar, and over the whole picture it holds the count down (5 reversals in recording 73's 190
minutes). So reversals are now counted on the scene alone: the box from 350 to 995 across and 160 to
535 down in the 1280 x 720 picture, off every panel, at the same scale (97 x 56) and the same 3
pixels. Counted that way, recording 72 reverses at 1357 of its 29247 pairs (4.6%), against 922 (3.2%)
over the whole picture.
Recording 49 (131 minutes) reverses at 634 of its 15928 frame pairs (4.0%), and every second
picture alone at 547 of 7964 (6.9%), more than recording 48. Two stretches stand out. From 62.6 to
64.7 minutes the bot dug its way through a swamp's trees: with no room behind it the camera looks
from the bot's eyes, and it looked where the bot's head pointed, hard up, down and round as the bot
dug from block to block. Now it looks from the eyes the way it was looking before (along its
heading, which follows where the bot goes), a little down. In a unit test where the bot, in a tree's
crown, turns its head every third of a second, the view turned up to 111 degrees from one picture
to the next (61 on average, pictures half a second apart) and now does not turn. The other, at 83.5
minutes in the Nether fortress, was two pictures of nothing but netherrack as the bot dug down from
the top of the ground into a trench, before the camera pulled in to it. Played over in a test, the
point the camera looks at (which lags behind the bot) cut through the corner of the step down; with
that point in the rock every spot round it was rock too, and the camera went into the bot's eyes
for its hold, looking along its heading at the rock a block or two off. Now that point is kept out
of the rock. Two more came up in the same tests: pulled in no closer than 1.2 blocks, the camera
could stop just behind the corner that had blocked it, a tenth of a block from the rock's face (it
now goes to its chosen spot instead, whose line to the bot was checked); and looking nearly
straight down a shaft, a small sideways step of the bot turned the picture right round (the yaw
now keeps to the camera's heading there). Over seven made-up scenes (a staircase dug down, a shaft,
recording 49's step down into a trench, three winding caves and hills with overhangs; 414
pictures half a second apart), pictures of nothing but rock with the bot out of them went from 26
to 10, turns of more than 0.5 rad between pictures from 34 to 8, and the bot hidden behind rock from
9 to 10; jumps of the camera of more than 3 blocks between pictures went up, from 21 to 32, mostly
in the caves, where it now goes to its spot rather than stopping behind a corner
(`npx tsx scripts/camera-bench.ts [another checkout]` plays the scenes over).
Recording 50 (77 minutes) reverses at 336 of its 9792 frame pairs (3.4%), under recording 49's
4.0%. The most in any 100 pictures, 27, came about 3:20 to 3:55 into it, as it fought a creeper and
then hunted through a close birch and oak wood: with leaves on every side, the camera swung from
one gap to another, and one picture was nothing but leaves.
Recording 51 (70 minutes) reverses at 189 of its 8901 frame pairs (2.1%), the fewest of the
recordings measured so far (48 to 50 had 2.6 to 4.0%). The pairs counted include the 141 slots
where the timelapse repeated a picture that came late, which show no motion. Its sharpest burst
(pictures 1477 to 1487, 10.5 minutes in) was the bot pillaring up a shaft it had dug and coming out
beside a tree. The camera had followed it up in a cutaway from the rock; once the bot dug through
the grass there was sky over it, so the camera could no longer be in the rock, every spot round it
was a tenth of a block from the shaft's walls, and it went into the bot's eyes. The viewer draws
the bot, so three pictures were the inside of its head and shirt, before the camera jumped out
above. Now a bot with rock on three or four sides of the point looked at counts as underground too
(the cutaway holds until it is out of the shaft), and the view from its eyes is taken from 0.4
blocks in front of its face, clear of its head. A unit test plays the climb over: the code before
gave six pictures from the eyes (the bot at y 61 to 63.5), now none, and none from inside the bot.
On the camera bench's seven scenes, old against new: pictures of nothing but rock 10 and 11 (two
more in a cave where the view from the eyes is now 0.4 blocks nearer the rock ahead, one fewer
on the staircase), the bot hidden behind rock 10 and 8, jumps of more than 3 blocks 32 and 29,
turns of more than 0.5 rad 8 and 8, the bot off the middle 79 and 78, pictures from the eyes 12
and 12. The bench now counts those, and pictures from inside the bot (none in either).
Recording 52 (66 minutes) reverses at 350 of its 8513 frame pairs (4.1%), and 142 of them came in
6 minutes, pictures 2600 to 3302 (21.7 to 27.5 minutes in), as the bot hunted chickens in an oak and
birch wood whose crowns began 2 blocks over its feet. Every spot over its head was in the leaves; it
wound round trunk after trunk and turned back again and again, and the camera, lagging 4 blocks off,
ended up beside it or ahead of it behind a trunk, hopped from spot to spot, and went into its eyes.
To play that over, a test bot walked for 3 minutes through the same wood on a test server (the same
seed, so the same trees), and its feet at every tick and the blocks round its way are a bench scene
(`scripts/bench/wood52.json.gz`). Under such leaves the camera now keeps to the bot's own trail:
where its feet were, at head height, 3.5 to 6.5 blocks from it (else 2 to 8), with a clear line to
it; of those, the one both near the camera and near 4.5 blocks from the bot. The way it walked is clear of trunks and has
room under the leaves. It glides there with a short lag and no faster than 6 blocks a second (3
between two pictures), so where the old camera pulled in to the first trunk or leaf on its line,
it no longer jumps. Walking on, the bot keeps the camera behind it; turning back towards it, the
camera backs off along the way the bot came by. On wood52, old against new: jumps of more than 3
blocks 41 and 0, pictures from the eyes 67 and 0, the bot off the middle 146 and 52, turns of more
than 0.5 rad 52 and 35, back-and-forth turns 65 and 31. The cost is the bot behind a trunk more
often, in 22 pictures of 361 against 6, and leaves between in 36 against 13 (a trunk passes between
as the camera follows; the old camera jumped round it). A second walk, through the oaks where
recording 53 began (`wood53`, not used to choose the settings), gave much the same: jumps 18 and 1,
from the eyes 30 and 0, off the middle 54 and 34, back and forth 38 and 25, behind a trunk 2 and 13,
turns 7 and 14. The other seven scenes are as they were. A unit test walks a bot round a made-up wood
with leaves 2 blocks over it: the old camera looked from its eyes in all 26 pictures; now none, the
camera never in a block or over the leaves, and never more than 3 blocks from one picture to the next.
Recording 53 (86 minutes) reverses at 502 of its 10873 frame pairs (4.6%): 3.0% in the Overworld,
5.7% in the Nether, and 77 of 400 (19%) in pictures 7800 to 8200, 63 to 66 minutes in, as the bot
went through a basalt delta on its way back to its portal and tunnelled on. Its pictures there show
the camera popping in and out of the basalt columns. A test bot walked 3 minutes from where recording
53's bot went in, over the columns and, digging where it had to, down into the caves under them
(`scripts/bench/basalt53.json.gz`). The camera, lagging 7 to 10 blocks behind, lost the bot behind a
column it had just walked past and was put 1.4 to 2.5 blocks from its back in one picture, 22 times.
Now, when something comes between them, the camera is pulled in no faster than 6 blocks a second (3
between two pictures); only if the bot is still hidden after a second does it cut to it. On
basalt53, old against new: jumps of more than 3 blocks 22 and 8, back-and-forth turns 27 and 16, the
bot off the middle 27 and 12. The cost is the bot behind rock in 22 pictures of 368 against 3. Over
all ten scenes: jumps 52 and 19, back and forth 129 and 94, off the middle 191 and 165, pictures of
nothing but rock 14 and 12, and the bot hidden 46 and 92; outside the two woods, the 57 hidden
pictures come one or two at a time (29 and 14 times), never more. Tried and dropped: counting the
whole Nether as under rock, so the camera may always go into the columns (no better on basalt53:
jumps 22 and 24, back and forth 27 and 27), and the wood's trail camera in the Nether (the bot walks
half a block from the columns, and the spots on its trail were round a corner within a second: the
bot hidden in 126 pictures). A unit test walks a bot round five corners between basalt columns: the
old camera jumped 5 times, 5 to 9 blocks; now 2, the bot never hidden for more than 2 pictures running.
Recording 56 (91 minutes) reverses at 284 of its 11562 frame pairs (2.5%): 1.6% in the Overworld,
3.2% in the Nether. The most in any 100 pictures, 27, came about 55 minutes in, at a blaze spawner in
a fortress, as the bot built a pillar, hid in a hole and fought from walls; its pictures there show
the bot behind the fortress's nether-brick walls and the camera close up against them. A test bot
walked that fortress twice, and both walks are bench scenes: to and fro through its corridors and the
basalt round it (`fortress56`, 366 pictures), and from floor to floor 20 to 50 blocks a leg, as
`killBlazes` walks a fortress (`tour56`, 410). The camera as it is hides the bot in 38 and 6 of them,
jumps more than 3 blocks 10 and 4 times, and is off the middle 28 and 10 times; every hidden picture
on `fortress56` came with rock over the bot and the camera being pulled in no faster than 6 blocks a
second. Tried and dropped: a nearer camera under rock (at half the distance, 0.65 and 0.8 of it). Over
all twelve scenes it hid the bot in 121, 133 and 140 pictures against 136, but put it off the middle in
328, 252 and 226 against 203, and the back and forth went from 130 to 147, 155 and 135. The timelapse
now also writes a camera log beside the video (`data/timelapse-<stamp>-camera.jsonl`, 20 lines a second,
about 11 MB an hour; `VIEWER_CAMERA_LOG` for a plain run): a line per camera step with the time, the dimension, the
bot's and the camera's positions, the yaw, the pitch, and the way the camera is placed (from the eyes,
on the bot's trail in a wood, one of its spots round the bot, and whether it is under rock, under
leaves or being pulled in), so a recording's worst stretch can be read by what the camera was doing.
Recording 58's most back-and-forth stretch so far (7 to 10 minutes in, mining iron in a shallow cave
under a hill, the camera hopping between its spots behind, above and beside the bot) is a bench scene
too, `mine58`: the bot's own path from that camera log, over the blocks as the server saved them just
after. Tried and dropped there: holding a spot for 2 or 3 s after a hop, and keeping a blocked spot down
to 2.5 or 3 blocks of room. Over all thirteen scenes those put the bot off the middle in 261 to 368
pictures against 215, holding put the view in the bot's eyes in 119 to 154 against 12, and the back and
forth came to 138 to 156 against 139.
Recording 58 as a whole turned one way and straight back at 161 of its 6326 pairs of pictures (2.5%),
85 of them with the camera on the bot's trail in a wood, 75 of those between 20 and 28 minutes in
(fighting spiders, breaking gravel for flint and looking for chickens among oaks). On the trail the
camera is 4 to 5 blocks behind the bot and moves as fast as it does, so the line from it to the bot
turned with each bend of the bot's way, 5 to 10 degrees one way and back between pictures, about as
much from the camera moving as from the bot. Three minutes of that wood are a bench scene too,
`wood58` (29 of its 361 pictures turned back). Now, with the bot near the middle of the picture, the
view turns slowly (up to 4 s at the very middle), and at the old rate once the bot is a quarter
radian (14 degrees) off it. Over the fourteen scenes: 71 turns one way and straight back against 168
(`wood58` 11, `wood52` 9 against 31), with the bot more than 0.55 rad off the middle in 234 pictures
against 222 and nothing else changed. Tried and dropped: a slow turn on the trail whatever the bot's
place in the picture (at 1.6 s, 130 turns back but the bot off the middle in 416), and the slow
middle on the trail alone (123 to 153). A bot weaving a block to each side every 2 s still swings
the view, as it goes past the quarter radian each time (a unit test with 1.5 blocks every 3 s: 9
turns back before, none after; but that count went by where the pictures fell in the weave, and
summed over five such points it was 40 before and 30 after). Not yet seen in a recording.
Recording 59 turned one way and straight back at 223 of its 7177 pairs of pictures (3.1%), 106 of
them from 19:42 to 25:21 in, with the camera on the bot's trail in a wood at night (hunting chickens
for feathers and fighting what came). Its camera log over the worst 3 minutes has the view turning
one way and back 15 times and the camera sliding sideways one way and back 40 times: the bot ran,
and the camera, on its trail about 7 blocks behind, went every zig and zag of its way, each one
sliding the picture across and back. Those 3 minutes are a bench scene too, `wood59`, and the bench
now counts those slides as well (the turn plus the camera's sideways move over 6, as trees 6 blocks
off move across the picture). Now, on the trail, the camera goes sideways only 15% of the way at
each step while it can see the bot (the whole way once leaves come between), makes for a point on
the trail smoothed over 8 points (about 2 blocks) each side where the line from there is clear, and
keeps the point it is making for while that is 2.5 to 6.5 blocks from the bot and clear. With the
camera sliding across only slowly, a bot weaving to each side went past the quarter radian of slow
turning and the view swung after it instead, so on the trail that zone is now 0.35 rad. Over the
four woods: slides one way and back 44 against 100 (`wood59` 10 against 34), turns back 23 against
49, the bot behind leaves in 96 pictures against 87, behind anything in 75 against 64, and more than
0.55 rad off the middle in 125 against 115; the other eleven scenes the same. In a made-up weave
under leaves (2, 3 and 4 s, 1, 1.5 and 2.5 blocks to each side, five points in the weave where the
pictures fall): 95 turns back against 290, 83 of them in the weaves of 2.5 blocks. Tried and
dropped: a slower glide along the trail (at 0.7 s 58 slides, but the bot behind leaves in 121
pictures; at 1 s, 38 and 141), the camera closer on the trail (3.5 blocks: the bot off the middle in
136 pictures against 115), the slower glide only while the bot is in sight (59 slides, 111 behind
leaves), and a zone of 0.45 rad (77 turns back in the weave, but the bot more than 0.55 rad off the
middle in 161 pictures of the woods). Not yet seen in a recording.
Recording 60 turned one way and straight back at 461 of its 13163 pairs of pictures (3.5%), 62 of
them from 17:15 to 20:15 in, going up a wooded hillside by day after chickens. (Its pictures do not
come exactly two a second, so a picture's time is taken from its file, not its place in the run:
counted by place, the worst stretch looked like 19:00 to 25:00, and the camera log there did not
show it.) The way behind the bot was 3 to 4 blocks down the slope, too low for any spot on it, so
the trail spot went over to the far side of the bot, and the camera glided straight there: under
the bot, 2.5 blocks below its feet, looking 65 degrees up at the sky with the view spinning round.
Those 2 minutes 30 seconds are a bench scene, `wood60`; the bench now also counts the picture
sliding one way and straight back as shake.py does (where 20 rays across the picture met something,
put into the next picture's view, the median slide across), and can replay a recording's own camera
log through a scene (recording 60's: 27 such slides in `wood60`). Ruled out: the viewer page easing
the camera's position over 50 ms but turning it at once, and pictures taken up to a quarter second
early or late (8 to 10 slides with either, as without, on 3 minutes of its log). Now, on a slope, a spot on the
way the bot came up is raised to 2.5 blocks under its eyes where the air over it is free (and taken
from as far as 5 blocks under its feet), the camera on the trail keeps no lower than that as far as
the air over it goes (its height lags 1.3 s on a glide, so going up a slope it fell 3 to 5 blocks
under the bot's eyes), and it goes round the bot to a spot on its far side rather than under or
through it, keeping 2.5 blocks across from it. The bench now also counts pictures looking more than
0.5 rad up at the bot. Over the sixteen scenes: those 0 against 44, the bot hidden in 241 pictures
against 259, more than 0.5 rad of turn between two pictures in 72 against 81, the bot more than 0.55
rad off the middle in 268 against 275, slides one way and back 170 against 176; the bot behind
leaves in 141 against 135, the rest the same. A unit test walks a bot up a wooded slope: the old
camera looked 0.69 rad up at it, and was more than 3 blocks under its eyes in 11 of 31 pictures.
Tried and dropped: raised to 1 block under its eyes (the bot hidden in 90 pictures of the five woods
against 102, but behind leaves in 146 against 135, and 108 slides against 98), and a spot on the
far side costing more (no change in any scene). Not yet seen in a recording.
Recording 62's bot climbed a shaft out of the ground into a wood on a hillside (13:13 in), and the
camera, gliding after it along its trail, was in the leaves for 5 pictures (13:17 to 13:20), the
pictures nothing but leaves. Those 2 minutes 30 seconds (12:00 to 14:30) are a bench scene,
`wood62`. Now the camera on the trail, in the leaves or with leaves or a trunk within 1.5 blocks in
front of it on its line to the bot for half a second, cuts to its spot on the trail, whose line to
the bot is clear. Over the six woods: pictures from in the leaves 8 against 26, with leaves between
the camera and the bot 129 against 149, jumps of over 3 blocks 58 against 43 (the cuts), turns one
way and straight back 69 against 67, slides so 183 against 184; the other scenes the same. Tried and
dropped: a cut at any leaves between them, however far from the camera (5 pictures in the leaves,
92 behind them, but 101 jumps), holding still rather than gliding on behind leaves, and keeping to
spots it could glide to in a clear line (no fewer pictures behind leaves either way: the leaves come
between as the bot walks). Not yet seen in a recording.
Recording 62's worst minute for shake (1:19 in) was in a Nether fortress: the bot going along its
corridors and covered ways and its own tunnels by them, the camera going between its eyes and spots
1 to 4 blocks behind it. Those 3 minutes (1:18:42 to 1:21:42) are a bench scene, `tunnel62`. Now,
under rock with less than 3 blocks of room at the best spot round the bot for a second, the camera
goes along the bot's own way as in a wood, until there are 4 blocks of room for 6 seconds; and
under rock, rock round the camera no longer counts as a screen in front of the bot. In that scene:
the picture sliding one way and straight back 2 times against 5, the mean slide 4.9 pixels against
5.8, the bot hidden in 25 pictures against 29 and far off the middle in 56 against 60. Over the
eighteen scenes: slides one way and back 184 against 188, turns one way and back 72 against 75,
no scene worse but `wood62`, with the bot hidden in 26 pictures against 24. Tried and dropped:
going by the room at the plain spot behind the bot instead (13 slides back in that scene). Not
yet seen in a recording.
Recording 62's bot dug and pillared its way 10 blocks up through netherrack to a fortress's floor
(1:42 to 1:44 in); at 1:43 its pictures turned one way and straight back 17 times, more than in
any other minute in the Nether but 1:19 (20). Every spot straight behind or beside the bot was
walled in by turns, and the camera pulled in to the bot's back and was cut out again. Those 2 minutes (1:42:00 to 1:44:00) are a bench scene,
`climb62`. Now, under rock with none of the usual spots clear, two more at 45 degrees behind the bot
to either side are tried too; and a camera whose spot is walled in goes to the one with most room
less 0.4 for each block it is from where the camera is, not simply the one with most room. In that
scene: the bot hidden in 22 pictures against 33, the picture sliding one way and straight back 10
times against 13, turns one way and back 2 against 5, but far off the middle in 24 against 20. Over
the nineteen scenes: slides one way and back 187 against 197, turns of over half a radian 90
against 97, jumps of over 3 blocks 62 against 66, pictures from the bot's eyes 68 against 81 (none
in the two caves against 12), turns one way and back 77 both, the bot hidden in 323 against 322.
Scenes made worse: `cave1` (the bot hidden in 13 pictures against 8, turns one way and back 6
against 1), `basalt53` (slides back 15 against 11, hidden 25 against 22), `tunnel62` (slides back 6
against 2), `cave2` (slides back 5 against 2) and `tour56` (turns back 3 against 1). Tried and
dropped: the two spots offered all the time (slides back 174 over the scenes, but three jumps of 3.8
to 5.6 blocks round the corners of the basalt-column unit test, which allows two), four spots in
place of the two (185), the distance counted at 0.2 or 0.6 a block (188 and 189), and each spot's room measured
from the bot's head as well as from where the camera looks (pictures from its eyes 31 against 7 in
`climb62`). Not yet seen in a recording.
Recording 64's pictures turned one way and straight back most on a wooded hillside, the bot
running from a creeper among birches and on after spiders, 23:37 to 25:07 in (31 times in that
minute and a half, the most of any in its first 45 minutes). Those 90 seconds are a bench scene,
`wood64`. There, as the bot ran down the hill, the camera on its trail was up to 7 blocks over its
head in the birches' crowns, looking 60 degrees down at it: going down a slope the camera's height
lags as it does going up. Tried and dropped: a ceiling to match the floor (TRAIL_DROP), no more
than 2, 2.5, 3 or 4 blocks over the bot's eyes as far as the air under the camera goes. At 2
blocks, over the twenty scenes, the bot was behind leaves in 123 pictures against 143, but hidden
in 352 against 343, slides one way and back 205 against 195 and jumps of over 3 blocks 68 against
64; at 4 blocks hardly anything changed. The bench counts 8 slides one way and back in that scene
(10 with the camera the recording logged), well short of the 31 in the pictures: there the turns
back look to come mostly from birch trunks close to the camera going past as it follows a bot
running through them, which the bench's slide (the middle one over the picture) leaves out; and in
2 of the pictures a mob going by right beside the camera filled the picture.
A second bench draws the pictures themselves (`npx tsx scripts/camera-pictures.ts [another
checkout]`): it plays the wood scenes over in the timelapse's own viewer in a headless browser, with
no server, two pictures a second, and counts turns back as the recordings' pictures are counted
(made grey and 192 by 108, the slide from one to the next found by phase correlation, a turn back
where two slides in a row of 3 pixels or more go opposite ways). On `wood64` it counts 27, against
the 31 in recording 64's own pictures there and the 8 the camera bench counts, and 27 again on a
second run. Over the other woods: `wood52` 69 in 361 pictures, `wood53` 48 in 365, `wood58` 68 in
360 and `wood59` 46 in 360. With MARKS=1 it puts each turn back down to a cause: the camera's own
turn (the slide a turn of it makes, fitted over the scene, gives both slides), the camera going one
way across and straight back, or neither. In `wood64` that came to 0, 1 and 26, in `wood58` to 0, 1
and 67: what turns back is not the camera but trunks and leaves close to the lens sweeping across
the picture as it follows the bot through the trees. Two answers to that were tried with it and
dropped: keeping the camera a block clear of any block at its height (`wood52`, `wood53`, `wood58`
and `wood59`: 232 turns back against 231), and leaving out of the picture the trunk and leaf blocks
within 1.5 blocks of the lens (`wood64` and `wood58`: 97 against 95).
Recording 66's jungle is a bench scene too, `jungle66`: 90 seconds of its bot among jungle trees
after sheep for a bed (5:27 to 6:57 in), where some of its pictures were nothing but a trunk or
leaves at the lens. The picture bench counts 41 turns back in its 180 pictures (41 again on a second
run), and 87 pictures with a log or leaf block in sight within 1 block of the lens; the camera on its
trail was a median 6.4 blocks from the bot's head. Tried there and dropped (turns back, then such
pictures): the point the trail aims at 2.5 blocks over the bot's feet instead of 1.5 (39, 63), or 3.5
(50, 57); a check that the way from the lens to the bot's head has room to the sides, 0.9 or 0.5
blocks (39, 82; 39, 88); both, at 2.5 or 3 (41, 55; 42, 54); the trail 0.7 times as far back (54, 85);
and the view from the bot's eyes under the canopy (56, 91). Over all eight woods the aim at 2.5 with
the room check had 425 turns back against 386 and 661 such pictures against 616, and the aim at 2.5
alone 408 and 724: what helped in the jungle cost more in the other woods.
Recording 72's bot walled itself in on a nether fortress about 58 minutes in and camped there more
than five minutes, and the camera log has it looking from the bot's eyes under rock in all 7184 rows
from 1:42 to 1:47 (by the clock): the video there was a dark brick wall at the lens. Those 2 minutes
30 seconds (1:40:00 to 1:42:30 of the clock) are a bench scene now, `camp72`, in both benches. Now a
bot shut in for 3 seconds (rock over its head and on all 8 sides of its two cells, at feet and head
height, and none in them) gets a shell: the rock in the 3 by 3 by 3 round it, its floor left out,
which the camera takes for air and the viewer draws as glass, so the picture is the bot in a glass
box from outside. The shell stays while 7 of the 8 sides are rock (a window opened to strike out),
comes down 1.5 seconds after the walls do, and the camera cuts at each switch. On the camera bench's
`camp72`, old against new: pictures of nothing but rock 207 and 62, the bot hidden behind rock 65
and 65 (all before the walls), the bot off the middle 169 and 24, pictures from the eyes 161 and 16,
pans back 9 and 9, and a mean pan of 8.2 and 3.3 pixels; the picture bench counts 13 turns back in
both, at the same 13 times, all before the walls. The other 22 scenes have the same numbers to the
last count. Tried there and dropped: raising the shell on 7 sides (steps dug down gave it, and
`tunnel62` changed), a glide instead of a cut at the switch (18 turns back against 13: the camera
slid out through the rock), and counting rock in the bot's own two cells (in `wood62` the bot stands
in the pillar it built, and the camera went inside the bot in 9 pictures against 2, or 16 with 7
sides). Not yet seen in a recording.
Recording 85's pictures turned back 24 times in its 164th minute, one of its three worst, as the bot
walked and tunnelled up and down netherrack stairs in the Nether, the camera hopping between its
spots round the bot. Two minutes of its camera log there (9780 to 9900 s) are a bench scene,
`nether85`. On the camera bench, over it and the seven other scenes under rock, the camera as it is
jumps more than 3 blocks 47 times (11 in `nether85`) and hides the bot in 252 pictures (26). Tried
there and dropped: holding the pull-in for 2 s before the cut instead of 1 (jumps 18, 4 in
`nether85`, but the bot hidden in 275, and on the picture bench, over six of those scenes, 282 turns
back against 248, 30 against 25 in `nether85`); a faster pull-in, 9 or 12 blocks a second (jumps 111
and 116); keeping the camera's spot with less room, down to 3, 2.5 or 2 blocks (the bot off the middle
in 222 to 240 pictures against 179); and going over to the camera along the bot's own way, as in a tight
tunnel, once it has been pulled in for 0.3 or 0.6 s, for the next 0.1 to 15 s (`nether85` jumps 1 to 4,
but over the eight scenes the bot hidden in 342 to 492 pictures).
The viewer's browser scripts were built when worlds began at y 0, and drew nothing below it: in
recording 28 everything from the diamond level down, obsidian and portal included, was the bot alone
in a blue sky, and most of the back-and-forth that made the camera look shaky in that video fell
in those stretches, where there were no walls to see the motion against. The agent
serves those scripts with six spots changed (the two section loops, the two section lookups and
the two face checks now start at y -64), and a depth check in a room carved at y -42 showed the deepslate,
the ore and the room's floor where before there was sky (`test/unit/viewer.test.ts` checks that the
installed scripts still match; if a newer prismarine-viewer changes them, they are served as they
are, with a warning). The scripts also paint the sky light blue in every dimension, so in recording
41 each gap in the Nether's rock, and each cutaway through it, showed an overworld sky; a seventh
change lets the agent set the colour, and it sends the dimension's own: the Nether's dark red fog
(#330808), the End's dark sky, light blue elsewhere, changed when the bot goes through a portal.

Other flags:

| Flag | Meaning |
| --- | --- |
| `--until <milestone>` | Stop once this milestone is done, for example `--until iron_pickaxe` (ids in the curriculum table below). Default: the whole curriculum. |
| `--goal "<text>"` | Work on a custom goal instead of the curriculum. If it names an amount of an item, such as `"collect 10 cobblestone"`, completion is checked in code; otherwise the run ends at `--max-turns`. |
| `--max-turns <n>` | Stop after n turns (default 200). |
| `--follow` | With `--viewer`: the chase camera. |
| `--steady-camera` | With `--follow`: the steadier chase camera for timelapses (see above). |
| `--fresh` | Ignore saved progress and start the curriculum over. |
| `--no-reflexes` | Turn the reflex layer off (deaths are still recorded). For comparison runs. |
| `--from <milestone>` | Start at a later milestone, counting the earlier ones as done (to try a late milestone with items you gave the bot). |
| `--no-reconnect` | Exit when the server drops the bot. By default the agent reconnects (after 5 s, then waits that grow to 2 minutes) and carries on from its saved progress; a server that was never reachable, bad settings or a missing Claude login still fail at once. |
| `--provider scripted` | Use a fixed script instead of Claude (see Testing). |

Progress is saved after every turn, so stopping with Ctrl-C and running `npm start` again carries on
where it left off. Press Ctrl-C twice to quit without waiting for the current step. SIGTERM (from a
timeout or a process manager) stops after the current step in the same way.

An error that nothing catches (one thrown in an event handler, such as a physics tick) no longer ends
the run: `npm start` and the timelapse recorder log it with its stack, stop the walk under way and go
on; five within two minutes stop the run cleanly. Recording 70 ended 2 hours in, just through its
portal into the Nether, when a pathfinder step hook read the position of a block in a chunk not yet
loaded (the pathfinder passes a stub with none) and threw. That hook now skips such blocks, and a
hook that throws costs its move 101 (left out) instead; a unit test steps toward an unloaded chunk by
a danger zone and throws on the old code with recording 70's TypeError.

### Configuration (`.env`)

| Variable | Default | |
| --- | --- | --- |
| `CLAUDE_CODE_OAUTH_TOKEN` | empty | Only needed if you did not run `claude login`. |
| `LLM_MODEL` | `claude-opus-5-5` | |
| `LLM_EFFORT` | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. |
| `LLM_TIMEOUT_MS` | `300000` | Per model call. |
| `MC_HOST`, `MC_PORT` | `localhost`, `25565` | |
| `MC_USERNAME` | `Agent` | |
| `MC_VERSION` | `26.1` | |
| `ACTION_TIMEOUT_MS` | `60000` | Hard limit for each piece of generated code. |
| `VIEWER_PORT` | `3007` | |
| `DATA_DIR` | `./data` | Progress, world memory and logs. |
| `SKILLS_DIR` | `./skills` | The learned skill library. |

### Usage limits

When the subscription's usage limit is reached, the agent pauses, logs when the limit resets, and
resumes on its own a minute after that time (if the reset time is not known, it retries after 15
minutes, then 30, then hourly). Pauses are recorded in `data/progress.json` and in the turn log.

The bot stays in the world while paused, so the reflexes keep it safe: once no mob is close enough
to follow it in, it digs a 1x1 hole three blocks deep, roofs it over, and waits there (still eating
if hungry, and fighting anything that does get in). When the pause ends it opens the roof, climbs
back out, and the turn that hit the limit is started again from a fresh observation. If there is no
good spot to dig (liquids nearby, an open cave below, nothing to roof it with) it stays put and
relies on the other reflexes.

## How it works

```
 Minecraft server ◀──▶┌────────────────────────── src/agent/loop.ts ─────────────────────────────────────┐
 26.1 (mineflayer)    │ OBSERVE ──────────▶ PLAN ───────────────▶ ACT ──────────────▶ REFLECT            │
        ▲             │ bot/observe.ts      llm/ (one interface)   sandbox/            result, error,    │
        │             │ snapshot, reflex    → {thought, subgoal,   node:vm, 60 s:      inventory change; │
        │             │ notes, places and     code, skills?}       bot, skills and     3 fails → rethink │
        │             │ notes it kept       retry once on bad JSON learned skills                        │
        │             │       ▲              │  ▲                  ▲                     │               │
        │             │       │   new skills ▼  │ top 8            │ skills, results     │               │
        │             │       │        skills/: learned library, keyword search ◀┘       │               │
        │             │       └──── goals/curriculum.ts: 25 milestones, checked in code ◀┘               │
        │             └────────────────────────────────────────────▲──▲──────────────────────────────────┘
        │        interrupt via the control lock (agent/control.ts) │  │ notes for the next turn
        │             ┌────────────────────────── src/reflex/ ─────┴──┴──────────────────────────────────┐
        └────────────▶│ every 250 ms, no LLM: lava > drowning > hide > flee > fight > fire > eat         │
                      │ > leave water > dig in/out during usage pauses                                   │
                      │ every physics tick: water-bucket fall clutch · deaths: cause, items lost         │
                      └──────────────────────────────────────────────────────────────────────────────────┘
    data/progress.json (resume, world memory) · data/logs/run-*.jsonl · skills/*.js
```

- **Observe**: position, dimension, health, food, time of day, full inventory, equipment, nearby
  blocks summarized within 16 blocks, the nearest notable blocks (ores, trees, water...), nearby
  entities with distances, the goal and the next two milestones, the places and notes in world
  memory, and the last results.
- **Plan**: the model gets the snapshot, the goal, the built-in skills (name and one line each), the
  learned skills most relevant to the goal, and the last few results, and must answer with JSON:
  `{"thought", "subgoal", "code"}`, plus `"skills"` when it wants to add to its library. Malformed
  JSON is sent back once with the parse error.
- **Act**: the code runs in a `node:vm` context that only contains the bot, the skills (built-in and
  learned), minecraft-data, `Vec3`, pathfinder goals, `sleep`, `log`, `findSkills` and the world
  memory functions `remember`, `forget` and `recall`. `require`, `process`, `eval`,
  the filesystem and the network are rejected before it runs; loops are instrumented so they can be
  stopped; each run is cut off after 60 seconds and everything the bot was doing is stopped.
  JavaScript cannot kill code, so what a stopped action leaves running goes on until it next
  checks: each action runs in an async scope of its own, and the bot's calls that act (walking,
  digging, placing, using and equipping things, opening containers, looking, the movement keys) are
  refused when they come from a stopped one, with a rejection, or doing nothing where a throw could
  end the process. Calls from anywhere else pass as before. In recording 50 a smelting action
  timed out on its way to a furnace; its walk's failure was caught and passed over, and eight
  seconds into the next action, a climb, it opened the furnace, and the climb failed with
  "invalid operation" (the sandbox unit test).
  `bot.dig` refuses a block with lava right behind it, and the block under the bot's feet when
  there is lava or a drop of four or more blocks below it.
- **Reflect**: success or error (with stack trace), the return value, and the inventory change go
  into the next prompt. After 3 failures on the same subgoal the model is told to rethink its
  approach. Whether a milestone is done is decided by code, never by the model.

The model is called through `query()` from the Claude Agent SDK with all built-in tools disabled,
`maxTurns: 1`, no settings or MCP servers loaded, and a JSON-only system prompt. Everything
model-specific sits behind the `LLMProvider` interface in `src/llm/types.ts`, so another provider
(for example the API with a key) can be added in one file.

The sandbox keeps honest mistakes contained (a stray `process.exit()`, an endless loop, a forgotten
`await`); it is not a security boundary against deliberately hostile code.

### Learned skills

Besides the built-in skills, the model writes its own. A reply can carry up to three:

```json
"skills": [{"name": "craftStonePickaxe", "params": "count = 1",
            "description": "crafts stone pickaxes; needs 3 cobblestone and 2 sticks each",
            "keywords": ["pickaxe", "stone", "tool"],
            "code": "await craftItem('stone_pickaxe', count); return countItem('stone_pickaxe');"}]
```

`src/skills/library.ts` checks each one (a camelCase name that isn't a built-in skill or a sandbox
global, at most 8,000 characters, the same static checks as the action code) and compiles it into the
same sandbox as the action, so a skill can call the built-in skills and other learned skills, and the
code in the same reply can call it at once. Its loops are instrumented and it is stopped with the
action.

A new skill is usable for the rest of the run, but is only saved once a call to it finishes without
an error: as `skills/<name>.js`, a plain `async function` with a comment header, plus an entry in
`skills/library.json` with its description, keywords and record ("worked 4 of 5 calls"). Calls cut off
by the time limit or a reflex count neither way. Sending a skill again under the same name replaces
it, and the version number goes up. You can read, edit or delete the files; they are loaded at start.

Every prompt lists the eight learned skills that best match the current milestone, subgoal and last
error (keyword search: words split from camelCase names, simple stemming, rarer words weigh more, and
skills that keep failing rank lower), plus any defined or used in the last few turns. `findSkills("smelt
iron")` in the model's code searches the rest. The scripted provider uses the same mechanism: its
first run defines `makeCraftingTable`, `craftStonePickaxe`, `getIronIngots` and so on, and later runs
find them in the prompt and only call them.

### Curriculum

The goal is a list of 25 milestones (`src/goals/curriculum.ts`), each checked in code after every
turn. The model sees the current one, with hints on how to do it in 26.1, and the next two.

| # | Milestone | Done when |
| --- | --- | --- |
| 1 | `wood` | 5 logs |
| 2 | `crafting_table` | a crafting table carried or within 32 blocks |
| 3 | `wooden_pickaxe` | any pickaxe |
| 4 | `stone_pickaxe` | a stone or better pickaxe |
| 5 | `stone_sword` | a stone or better sword |
| 6 | `furnace` | a furnace carried or within 32 blocks |
| 7 | `food` | safe food worth 20 hunger points |
| 8 | `torches` | 8 torches |
| 9 | `bed` | a bed carried (from then on the plan sleeps through each night) |
| 10 | `iron_pickaxe` | an iron or better pickaxe |
| 11 | `iron_armor` | an iron or better chestplate worn, and a shield |
| 12 | `water_bucket` | a water bucket |
| 13 | `bow_arrows` | a bow and 32 arrows (or 32 snowballs): for the blazes, which hover out of sword reach, and later the End crystals; made up top after the water bucket, before the dig for diamonds, so the climb for it is not made from the portal at the bottom |
| 14 | `diamond_pickaxe` | a diamond or netherite pickaxe |
| 15 | `obsidian` | 10 obsidian (or a lit nether portal within 16 blocks) |
| 16 | `nether_portal` | a lit nether portal within 16 blocks |
| 17 | `gold_helmet` | a piece of gold armour worn: piglins in the Nether leave a player in gold alone (a golden helmet protects as well as an iron one) |
| 18 | `enter_nether` | in the Nether |
| 19 | `blaze_rods` | 7 blaze rods (powder counts as half a rod) |
| 20 | `ender_pearls` | 12 ender pearls (eyes count too) |
| 21 | `eyes_of_ender` | 12 eyes of ender |
| 22 | `stronghold` | an end portal frame within 48 blocks |
| 23 | `end_portal` | an active End portal within 16 blocks |
| 24 | `enter_end` | in the End |
| 25 | `ender_dragon` | the dragon is dead: its death was seen, the game sent the end credits, the bot came home through the exit portal, or (in the End) the exit portal is open or the dragon egg is in sight |

Milestones are done in order. A later one can also count for earlier ones it shows were reached
(standing in the Nether means the portal, the obsidian and a diamond pickaxe were there), but only
where that holds: having 12 eyes of ender implies blaze rods and pearls were found, while stumbling on
a stronghold implies nothing about the eyes. Each completion is logged with the turn and the number
of model calls it took.

A milestone that can wait can be set aside when the world doesn't offer it yet, as a player leaves
the bed for later when there are no sheep about. Three can: the bed; the bow and arrows (after 6
turns or more with no more string, flint, feathers or arrows: no chickens or spiders about; it comes
back when chickens are in sight, or once the eyes of ender are made, before the stronghold. With no
bow made, from two minutes before dusk (time 10000) until dawn it gets three times the turns, as a
player waits for the spiders the night brings, and near dusk with no chickens or feathers about it
goes looking for spiders rather than fail on the arrows; recording 43 set it aside at 10437 with no
string and went into the Nether with only the sword. Nor does it sleep through a night while the bow
still waits on string, as a player short of string stays up for the spiders. Nor, out under the sky
in three pieces of armour with a stone sword or better, while the bow is still to make (or was set
aside) with under 3 string: at night it spends its turns on spiders instead of sleep, until three
looks round at night find none (looks by day don't count: recording 55's bot looked three times by
day, when spiders don't come out, and went to bed at nightfall on the strength of them). At night `getString(n)` looks for as long as the action has time, and takes spiders out to 64 blocks (40 by day): recording 55's bot looked 40 blocks round and twice 40 blocks off at random each call and found none all night. The spider check (`test/integration/spiders.ts`) puts a bot in iron armour with a sword and shield on the surface at nightfall far from anywhere, reflexes on, and calls `getString(3)` in 55 s turns until it has 3 string, dies, or day comes (14 turns at most). At x/z 12000 the code before had 0 string after 14 turns and the new code 3 after 7; at -9000, -9000 both got there (4 in 12 turns before, 3 in 5 after). At -12000, 8000, which is on top of a giant jungle tree 28 blocks high, the code before got 1 string in 14 turns; after, 3 runs of 7 got there (3 or 4 string in 6 to 12 turns), and of the others one died of a fall off the tree, one fell 19 blocks to 4 health, and one spent three turns stuck on top of its leaves: the pathfinder can't climb down vines, and a bot up such a tree got down only by falling. It now digs down the trunk (see `downFromTree` under Base skills). Recording 54 slept through its first night in iron armour with 2 string,
worked on the bow by day, set it aside with no spider found, and went into the Nether with only a
sword (12 blazes round its walls at a fortress, and none shot). All three are checked by the unit
tests only so far. Down a mine early in the night (time 13000 to 18500), below y 50 with the Nether
next (from the diamond pickaxe on), in three pieces of armour with a stone sword or better and under
3 string, it climbs to the surface for the spiders (`climbUp(300)`, which stops at the open sky, then
the night hunt) instead of sleeping, unless such a climb failed in its last six turns: recording 65
slept through its night in its obsidian mine at y -55, built its portal down there, went into the
Nether with only a sword, and killed no blaze in its 30 minutes at a fortress. A climb that ran out
of time goes on at any height while it is still in the rock and the time is 21000 or less: the climb
used to stop at y 64, and recording 67's bot, mining under a mountain, climbed so three times (from 20,
34 and 47 minutes in), stopped each time at y 64 still in the rock, and slept there instead
of looking for spiders. A stone pickaxe made between two calls of the climb, or a climb begun before
the night, no longer ends it: recording 85's bot climbed from y −35 to y 78 in two calls, 253:28 to
255:16, still in the rock, made a stone pickaxe for its worn one, then went 58 blocks back down
toward its portal for the blaze rods, and up again the turn after, until it was stopped by hand
(fixed: on up past up to two pickaxe crafts; unit test, which fails on the planner before; not yet
in a live run). By day with the night near (time 4000 to 12999), on its way to the portal for the blaze rods
in the same kit with no bow and under 3 string, it climbs to the open sky if it is below y 55 or in
the rock and stays up there for the night's spiders (`getString(3)`, which looks round for one in the
shade meanwhile) instead of going through with only a sword; not in the morning, a whole day's wait,
nor once a hunt in its last turns found no spider in sight (unit test only; not yet in a live run). The climb up from a mine for food before the Nether (under 48 food points
carried, about to go through) goes to the open sky the same way: from y 64 in the rock its next
`climbUp(64)` went nowhere. That too is checked by the unit tests only.
It used
to be put off at once beside a portal just built deep in a mine with no chickens there, so the bot
went through the portal rather than climb away from it; recording 36 did that, met ten to sixteen
blazes round a spawner with only a sword, and was killed by them, so now the bow comes first, as a
player brings one to a fortress, and the walk back to the saved portal finds the way down again); and the gold helmet, which is gold close by, as
a player picks it up on the way, not a search of its own: it is put off at once with no gold ore
within 32 blocks (or in the Nether, or once blaze rods, pearls or eyes are carried), after 4 turns
without more gold, and comes back when gold ore is within 12 blocks in the Overworld before the
Nether. Down by the lava where the portal is cast there is usually some in reach. With 5 gold
carried it gets three times the turns, comes back without ore in sight, and an ingot counts as two
raw gold: recording 42 came to it with 6 raw gold and had it set aside twice "for no gold ore within
reach", once after a detour for leggings and once while smelting (6 raw became 4 ingots and 1 raw,
which the old count read as less). Gold left cooking in a furnace within 96 blocks counts as carried too: side run 15 had 4 ingots and the fifth still in the furnace ("gold ingots so far: 4 of 5 (raw gold 0, 1 more in the furnace)") when the helmet was set aside "for no gold ore near here", went into the Nether bare-headed and was killed by piglins (fixed: the furnace's gold counts as in hand; unit test; not yet in a live run). The bed: after 3 turns or more,
the last 3 with no more wool of one colour, it is put off ("Setting "A bed" aside after 3 turns
without progress (no sheep found): on to "Iron pickaxe"") and the model is told so. It comes back
when sheep are within 24 blocks or 3 wool of one colour are carried, and counts as done whenever a bed
is in the inventory (the log marks it "set aside earlier"). A milestone set aside that stalls again
is left for 12 turns, unless it gets further meanwhile (wool from sheep killed for food). Before this,
one run spent 16 minutes exploring for its last 2 wool while the iron waited, and ended 1,000 blocks
from where it started. On the test server, with every sheep killed as it came, the bed was set aside
after 3 turns in two runs out of two; with 2 wool given after that, the next turn went back to it and
made it.

Only turns on the milestone's own work use up its turns: a turn on something else (going back for
items after a death, a night's sleep, a sword, leggings) does not, though what it brings back still
counts as progress, and searching ("explore") always counts. Recording 44 had the bow set aside
"after 11 turns without progress", only 4 of them on the bow: the rest went on getting its things
back after a death, a night's sleep, a sword and leggings. Checked by the unit tests only so far.

The climb up to look for the bow's makings counts as work on the bow, but the bow is set aside only
after 3 of its turns began out under the sky in the Overworld, where chickens walk and spiders
roam (or after three times its turns in all, so a climb that never gets there doesn't hold it for
ever). Recording 50 climbed 120 blocks up from its portal for the bow, 7 turns of climbing and
tunnelling, and set the bow aside the moment it came out, without a turn spent looking. Then it
went all the way back down to its portal. Checked by the unit tests only so far.

The iron sword is part of `makeIronArmor`, but the `iron_armor` milestone is done with the chestplate
and the shield, so a call that ran out of iron or time before the sword left it out: recording 40 went
into the Nether with a stone sword. Between the armour and the Nether, after a step that went well
(a failure has its own rules), the scripted provider makes an iron sword first when none is carried
(`makeIronSword`), but not while a failed try at it is among the last 10 actions.

With a bow carried and feathers and flint in the bag, the scripted provider crafts the arrows they
make first, whatever the milestone (up to 64 arrows; not after a failure, nor again for a while once
it has failed). Recording 44 went into the Nether with a bow, 2 arrows, 2 feathers and 8 flint: after
a death, its bow-stage turns went to a sword and leggings, the stage was set aside, and the 8 arrows
were never made. It used the 2 it had on the first blazes. The crafting check's arrows case gives
recording 44's bag (a table, 3 planks, 2 feathers, 8 flint, no sticks) with no table nearby; it made
the 8 arrows on the test server, sticks on the way. The rule itself is checked by the unit tests.

In the same way, with 3 string or more and no bow, and wood for the sticks and a table, it crafts the
bow first at any stage past the weapon (not after a failure, nor again for a while once it has
failed). Recording 75 finished the bow stage with 32 snowballs, then took 17 string from cave spiders
at their spawners and went into the Nether with 26 arrows and no bow; its first bow was made only
after it died there. Checked by a unit test; not yet in a live run.

When a skill fails with "Try explore() first" (nothing it needs within reach) at a stage that has no
rule of its own for that, in the Overworld and at y 45 or higher, the scripted provider explores
somewhere new (`explore('random', 48)`) before trying again. Recording 45, after a death, spent 12
turns in under 3 minutes (#76 to #87) going back and forth between a furnace it couldn't make (8
cobblestone needed, 1 carried) and stone it couldn't find: 5 times "No stone within 48 blocks that the
bot could reach (64 more deep under water, too far down to dive for). Try explore() first." That rule
is checked by the unit tests only. The stone stages (stone pickaxe, stone sword, furnace) explore for
stone after such a failure only when the bag lacks the stone they need: side run 2's wooden pickaxe
broke as it dug down a shaft at y 12 with 64 cobblestone or more on it, and because the turn before had timed
out (a long travel), the next turn went off to explore for stone and climbed 50 blocks back up. Checked
by the unit tests (`test/unit/stone-tools.test.ts`; the code before chose to explore in that case).

Recording 40 also went in wearing only the chestplate. Three hits from an enderman took it from 14.5
health to 3, and a ghast finished it. So from the obsidian step on, once the diamond pickaxe is made
(deep down, where the iron is), it makes iron leggings and boots (`makeIronLegsBoots`, 11 ingots)
on the same terms, after the sword. That is 13 armour points against 6. The head is left for the
gold helmet. In recording 41 (in with the leggings, no boots) the rule fired at a bad moment, among
others: 60 blocks down with 9 of its 10
obsidian cast, it went up to its furnace for the iron, was buried in gravel twice on the way (20
health to 12), and dug the 60 blocks down again for the last block, about three minutes lost. Now
the rule waits while a cast is under way (some obsidian made) and while the portal is still to
build on it; the unit tests check when it fires. A call that runs out of time with raw iron, ingots
or one of the two pieces gained is no failure for this rule: recording 43's call ran out of time with
7 raw iron in hand, and the rule had stopped there.

Nor is one that stopped with iron in hand or still in the furnace ("iron ingots so far: 0 of 11 (raw
iron 0, 6 more in the furnace)"). Smelting takes 10 s an ingot, which outlasts one action. Recording 56
counted each of its three such calls as a failure, 10 actions apart, the last at 4 of 7 ingots with 3
more cooking. It went into the Nether with 4 ingots and 3 raw iron in its bag, and fought blazes in a
chestplate and a gold helmet. Now up to four such calls in a row go on straight away, and two that ran
out of time with nothing cooking still pause it. `makeIronLegsBoots` also now gets the iron for both
pieces at once: one dig and one furnace load, not 7 and then 4. When it runs out of time, it makes
the leggings from whatever is smelted, so that work is kept. This is checked by the unit tests, and on
a test server: two runs from the obsidian stage, with a chestplate on, each had leggings and boots on
after four calls of `makeIronLegsBoots`, one straight after another (3 min 40 s and 3 min 15 s), and
one of them went on to light the portal 15 turns in.

Recording 58 showed two more ways this went wrong. A call that ran out of time 3 steps from its
crafting table, 12 raw iron gained, was told the table was out of reach; that now reads as running out
of time (see `craftItem`), and counts as on the way. And with nothing to burn at y -13 it climbed 75
blocks for wood, then dug straight back down for the lava with none, and two turns later, at y -35,
set off for a log 117 blocks off on the surface. Now, once up from a mine for wood, it goes on up if
the climb stopped short and cuts 4 logs at the top before anything else; and `mineBlock` walks to a
block seen far off only from where the bot could see it: not under rock, and not more than 24 blocks
below it. Both are checked by the unit tests only, not yet in a run.

Wood to take down a mine: up top in the Overworld, from the torches to the obsidian, with a stone or
iron pickaxe, under three logs' worth of wood carried (12 planks, counting a log as 4 and two sticks as
one) and a log within 24 blocks and 6 up or down, the scripted provider cuts a few logs first (`wood
to take down`), as a player takes wood along for sticks. Not after a failure, nor while a failed try
is among the last 8 actions, nor with a diamond pickaxe, nor at night with no armour for a stage it
waits out in a hole. Side run 6's bot (unrecorded) dug down for the night with a log and 2 sticks:
its stone pickaxe wore out on the way, the new one at y 51 took the log and the sticks, and the iron
pickaxe then had 1 plank for its 2 sticks; the logs it went for, 13 and 16 blocks over its head, were not got
in 30 s. Side run 5's pickaxe wore out at y -40 with 1 plank, and it climbed up for wood. Checked by
the unit tests only, not yet in a run. To the 12 it adds the wood for what is still to make down
there: 6 planks for the shield before the armour is done, and 4 for a table if none is carried.
Recording 89's bot went down with 12 planks' worth and spent it on its shield, a second table (the
first was left in the mine when an action timed out), an iron pickaxe and four stone pickaxes; at
y 16 its last stone pickaxe wore out with no stick left to make another, and it was 8 minutes before
it had one again, dug up to the trees at y 92 (fixed: since the code of 17 December 08:39; unit test;
in side run 19, with 21 planks' worth on it and its shield still to come, it cut 3 logs from a tree close by to take down the mine, and at y 16 made sticks for two stone pickaxes and then its shield from them).

Wood for the Nether: from the bow to the blaze rods, the same rule takes logs up to 24 planks' worth
(`wood for the Nether`), with a diamond pickaxe too, as nothing grows in the Nether to cut but the
forests' stems and netherrack wears pickaxes out. Recording 69's bot went through with a log and a
stick, and its diamond, iron and stone pickaxes wore out on netherrack in 34 minutes. Now, with under 8
planks' worth (a table and two pickaxes' sticks) and no tree close, it goes for one further off as
well, as `mineBlock` looks out to the skyline. Recording 77's bot made a bow with its last log and planks up on
a mountain at y 94, no tree in the 16 blocks it is told of, dug down to its portal and went through with
a stick; its diamond pickaxe wore out under the lava sea, and with no table and no planks it dug on by
hand. It is the last thing done before the portal, at the surface, after the food, the arrows and the
rest, which a walk to a far tree would otherwise hold up. The tree further off is checked by the unit
tests only, not yet in a run.

Out of the Overworld with no pickaxe and no stone for one (cobblestone, cobbled deepslate or
blackstone, all of which make a stone one), the scripted provider makes a wooden one from the wood
carried, as netherrack dug by hand gives nothing. Later in side run 6, its last stone pickaxe wore out
on a Nether ledge between two drops, the stone it had carried gone into its bridges; with 4 planks and
2 logs in the bag it went on without one, and 15 `findFortress` calls in 7 minutes each ended "out of
blocks" having dug none, until the run was stopped. Checked by the unit tests only, not yet in a run.
With no pickaxe and the makings of one (three diamonds or three stone, and the sticks for it, from
sticks, planks or a log or stem, one log making eight), the scripted provider makes a diamond one if
it carries three diamonds, else a stone one. Side run 8's bot (unrecorded) wore out its last pickaxes
tunnelling for a fortress, and with 4 diamonds, 14 stone, 2 logs, 2 crimson stems and a plank in the
bag (logs and stems were not counted as wood for sticks, and with stone in the bag the wooden one
was not for it) tunnelled on by hand for 20 minutes and more at a block every 4 s, netherrack giving
nothing. Started in the Nether with that bag and no
pickaxe, the code before made none and in 2 turns came 4 blocks nearer a fortress in sight, digging
nothing up; the new code made a diamond pickaxe in its first turn (6 s) and dug 154 netherrack in its
second (one run each).
That stone had gone into bridges: the Nether skills built with the first throwaway block in the bag,
and its 55 cobbled deepslate and 18 cobblestone went in one call with netherrack beside them. They
now build with any other throwaway block first, and in the Nether keep back 15 of the stone a stone
pickaxe is made of (five pickaxes), counting only what is over that as blocks to build with; a
reflex getting out of danger still takes any block. Six (two pickaxes) were kept back until recording
80: its bot, on its way back to its portal 378 blocks off with its iron pickaxe worn out, had worn out
the last stone pickaxe it could make 5 minutes into the walk, and dug on by hand at y 112, 5 to 13
blocks a call for 12 calls (unit test; not yet in a live run). Checked by the unit tests; the bridge-up, pillar-strand,
build-down, mine-out and pit-out checks still pass (one run each).

Food for the Nether: from the armour on, in the Overworld above y 50 and under the open sky, with less
than 96 food points carried (a cooked beef is 8, bread 5) and an animal in sight within 32 blocks, the
scripted provider hunts and cooks two first (`huntAndCook(2)`), but not while a try at it is among the
last 10 actions, nor with obsidian in hand for a cast. Recording 43 went into the Nether with 6
raw mutton and 3 cooked chicken (30 points) and 2 rotten flesh, had eaten all but the flesh
within 18 minutes, by the blaze spawner, and sat there at 6 health and food 17, too low for health to
come back. Up to 60, recording 60 went in with about 60 and ate the lot in 35 minutes, and recording
74 went in with about 70 and was sent back for food 24 minutes in, 565 blocks from its portal with no
rods, after healing from a skeleton's arrows, blaze fire and wither skeletons at the fortress; so up
to 96 now (checked by the unit tests). Recordings 76, 77 and 80 ran with that, and each was still
sent back for food from the Nether with no rods (setting off back at 63:26, about 640 blocks from its
portal; at 61:55, 540 blocks off; and at 76:18, 504 blocks off). Recording 80's bot hunted two pigs
while animals were in sight and went through with 66 points (5 bread, 4 cooked and 2 raw porkchops,
3 potatoes, as its inventory panel shows) once none were left in sight, and was sent back 13 minutes
in; the trip back and in again took 19 minutes. On the way to the portal (the enter-Nether
milestone) with none in sight, it now hunts and cooks too when the prompt's "Animals seen lately"
list has an animal with meat within 160 blocks (`huntAndCook` walks back to the nearest seen, with
`goToSeen`), at most 4 such turns in the last 12 (unit test; not yet in a live run). Out of food in the Nether (under 6 points
carried) and hurt (health under 14) or hungry (food under 18), with a portal known on that side, it
goes back through the portal to eat (`back for food`), not again while a try at it is among the last 6
actions; the unit tests check both. With under 16 points carried 64 blocks or more from the portal it
goes back at any health, and one point more for each 16 blocks past 64, 48 at most (`wayBackFood`;
38 points 420 blocks off): one turn's window fights at a spawner can eat 18. Recording 81's bot began
a turn 545 blocks from its portal with 21 points and ended it with only raw chicken, walled in on its
own bridge by a spawner at 13 health with 9 to 16 blazes about, and stayed there, its health never
coming back (unit test; not yet in a live run). Once on its way it goes on to the portal even where a walk leaves it
closer than 64 blocks: recording 67's bot set off back 246 blocks out, and each time a walk left it
inside that (61 blocks off, then 22) it turned round for the blaze rods, the first time walking back
out past 64 blocks and being sent home again. A walk that arrives by the portal counts as on the way
too, so the next turn goes in: side run 11's bot, its walk ending "Arrived" a few blocks from its
portal, turned round for the fortress 211 blocks off, was sent home again from there, and went to and
fro like that, by its portal five times in 6 minutes (a unit test checks that it now goes in; the planner before
sends it back to the fortress). Nor does a craft or two on the spot since the walk break that off (a
pickaxe, a bow from string, cooking what it carries; up to three such turns): recording 85's bot, back
for food from 752 blocks out, came to 2 blocks from its portal at 173:19, made a stone pickaxe and a bow
there, and set off back to its fortress 1250 blocks off, to be sent back for food again 265 blocks out at 176:11 (fixed: on through the portal after such crafts;
unit test, which fails on the planner before; not yet in a live run). On the way, the food that is
enough to turn round is enough for the way back from the fortress it would go back to (its distance
from the portal, where one is known), not from where the bot stands: each walk home lowers that.
Recording 87's bot, sent home for food 561 blocks out at 73:52, turned round for its fortress
whenever a walk took it a little nearer the portal and was sent home again a walk or two later, at
76:07, 79:01 and 82:01 (fixed: unit test; not yet in a live run). And for blaze rods with no fortress in sight but one
found before (saved under "Places you know"), it walks back to that one rather than search anew,
unless it went round a fortress with no spawner to be got at in its last 10 turns: the same bot, 250
blocks south of its fortress after that walk, searched on south for a new one. Both checked by the
unit tests only. Recording 89's bot fought blazes from its walls at the fortress at (-588, 50, 24)
from 236:45 to 241:17, and on its way to the portal to go home for food saw two more fortresses far
off, at 268:33 and 269:24; the second, at (-283, 53, -14), took the saved fortress's place. Back
with food at 286:26, it went to that one, `killBlazes` walked it over and found no spawner, the plan
searched 78 to 111 blocks off for another, and the next turn walked back to the one walked over:
`killBlazes` said so 16 times between 287:58 and 322:33 (fixed: since the code of 17 December 13:09; unit test; not yet in a live run). A
fortress walked over with no spawner found is now marked for 30 minutes, 128 blocks round: the
prompt says so beside it under "Places you know" ("walked over N min ago with no blaze spawner
found within 96 blocks: look for another part of it or another fortress (findFortress('<direction>')),
not back here"), the
scripted plans no longer walk back to it, and a `find another fortress` turn among the last 10
counts as going round a fortress, as `round the fortress` did. And a blaze in plain sight within 48
blocks in the Nether saves the bot's own spot as "blazes seen" (left as it is while the bot is
within 48 blocks of it), apart from "nether fortress", so a fortress seen far off no longer takes
away the place where the blazes were; after a walk-over with blazes seen elsewhere, the plan goes
back to those first. Raw meat is cooked before going through (`cook for the Nether`):
for the gold helmet, the way in, or blaze rods while in the Overworld, with 3 or more raw meat of a
kind, a furnace and fuel in the bag, it smelts them four at a time (40 s a turn), but not after a
failure or a failed try among the last 6 actions. Recording 53 went in with 13 raw chicken and 3 raw
mutton, a furnace and 15 coal in its bag besides 6 cooked, and ate 10 raw ones in there, 6 of them
chicken (raw chicken can poison); a unit test gives the planner that bag and gets the mutton cooked.
The kind cooked is the most filling of those it carries 3 or more of (beef and pork first), or the
biggest pile when it has 3 of none, in the Nether too: recording 87's bot carried 4 raw chicken and 2
raw mutton, a furnace and a coal down by its portal at y 0, the planner took the mutton as the more
filling kind, found too few of it to cook, and the bot went through with the chicken raw and 48 points
of cooked food, to be sent home for food 15 minutes later (see its row) (fixed: since the code of 17
December 04:32; unit test, which fails on the planner before; not yet in a live run).
And with less than 48 food points carried (three times what the way back from far off needs: the
way there, the way back and the time at the fortress), for the way
in or blaze rods in the Overworld, it gets food before going through wherever it is: down a mine or
under rock it climbs to the surface first (`up for food`), else it hunts and cooks (`food before the
Nether`), no more than 6 tries in 10 turns and not after a failed one. Recording 62's bot, back from a
death, killed one cow, mined iron through the night, went through its portal from the mine with 3 raw
beef, walked 81 blocks toward a fortress and was sent straight back for food. The floor was 32 points
until recording 67, whose bot went through from its mine with 42, was down to 12 ten minutes after
reaching a fortress (fires and fights burn food as health comes back), and walked back with no
blaze rods. Checked by the unit tests only; not yet seen in a run.

The scripted provider hunts and cooks with its `huntAndCook` skill, which now kills the animals close
by, a few in one go, before it puts a furnace down, as a player does with a herd. It first takes
out any meat left cooking in a furnace; then, while there are fewer than 5 pieces of raw meat in the
bag and under 30 s gone, it kills the nearest cow, pig, sheep, chicken or rabbit within 16 blocks; then
it cooks the most it has of one kind (2 or more), in the same call if that looks to fit (10 s a piece,
done by 40 s into the call), else in the next. An animal further off is still hunted one a call, and
with none in sight it walks back to animals seen on the way or looks round, as before. The skill before
killed one animal a call and cooked as soon as it had 2 pieces of a kind: recording 76's bot, re-gearing
after a death, killed 5 animals and put a furnace down four times in 9 turns (158:18 to 160:55) (fixed:
hunt first, then one furnace; scenario `hunt-cook`, old 0 of 2, new 3 of 3; not yet in a live run).

Arrows for the blazes: from the diamond pickaxe to blaze rods, in the Overworld above y 50 and under
the open sky, with a bow, fewer than 48 arrows, a chicken in sight within 32 blocks and 4 flint carried
or gravel in sight, the scripted provider tops the arrows up to 64 (`makeArrows(64)`), as a player
does before a fortress. Not after a failure, not with three tries among the last 10 actions, and not
after a try among them that failed or got nowhere (no arrows made and no flint or feathers gained).
Recording 72's bot went in with 20 arrows (it had set
the bow milestone aside short of its 32), killed 3 blazes at its first spawner, the last 2 with 7 shots
from a window, and had none left two minutes after the first; it ended with 6 rods, 2 of them from
blazes struck with the sword through windows in its walls. A blaze drops 0 or 1 rod, so 7 rods take
about 14 kills. Seen once in a live run: recording 75's bot, back on the surface after a death with
8 arrows and chickens about, tried at 91:22; that try broke 50 gravel for 7 flint and made no arrows
yet, and the rule then sent it on toward the Nether with its 8, as after a try that made none (fixed:
a try that gained flint or feathers counts as getting somewhere; unit test; not yet in a live run).

The ender pearls' trip back through the portal (by day, or from deep down by night) gets the same
food first: the 48-point floor and the stock-up while animals are about now cover it too. Recording
70's bot, back from the Nether with its 7 rods lost, took up the pearls by day at y 48 with 3 raw
beef, walked some 370 blocks toward its portal at y −54, and 38 blocks above it, by night, was sent
back up to the surface for food (y −16 to 49); it cooked a beef there, hunted spiders for string in
the dark, killed two cows, walked back down and went through 21 minutes after setting out. Unit tests give the planner 3 raw beef
for the pearls and get `food before the Nether` by day up top and `up for food` by night deep down;
the old planner went straight on with the pearls in both. Not yet seen in a run.

Blocks to build with are stocked the same way (`blocks for the Nether`): for the way in or blaze rods
in the Overworld, with a pickaxe and fewer than 96 blocks of every building kind together, it
tunnels 32 blocks down a mine or under rock, or mines the stone in sight up top; no more than 3
tries in 8 turns, not after a failed one, and not after a failure. Recording 83's portal stood in
the deep dark, where the tunnel stops at once by sculk, and three turns running tunnelled 0 blocks
in 0.0 s before the bot went through with 83 (fixed: a try that tunnelled or mined 0 ends it too;
unit test; not yet in a live run). Housekeeping now keeps two stacks
of cobbled deepslate, as of cobblestone, so the blocks dug round a portal built deep stay in the bag.
This floor is a player's habit, not drawn from a run: recording 65 went into the Nether with 124
blocks, more than it, and still had none left 14 minutes later, by a fortress over a 32-block drop
(one leg toward a spawner bridged 37 blocks, and each perch wall took 13); its walks toward the
fortress's floors then stopped at "a gap ahead" and its perch walls no longer closed. What tops up
there is the fortress's own bricks (see `restockFiller` in the `travelTo` row). Checked by the unit
tests only.

Ore that wants an iron pickaxe, with only a stone one carried, gets the iron one made, not one more
stone one. Recording 40, back from its death with a stone pickaxe, went for gold for its helmet and
crafted five more stone pickaxes in under five minutes, told each time that the ore "drops nothing
without the right tool (e.g. iron_pickaxe)", then set the helmet aside. Now that failure, with a
stone pickaxe and nothing better carried, calls `makeIronPickaxe` (a unit test checks it).

### World memory

`src/agent/world.ts` keeps what is worth finding again in `data/progress.json`, and every prompt
lists it with distances:

- **Places found for the model**: both ends of every nether portal the bot goes through, the
  stronghold's portal room when end portal frames come within 48 blocks, a nether fortress when
  nether bricks come within 32, and `water (overworld)`, a water source within 32 blocks in plain
  sight and not marked out of reach, looked for while no water bucket is carried, each time the bot
  has moved 16 blocks since the last look, and kept until one more than 24 blocks from it is seen.
  Recording 83's bot found a pool 24 blocks off, ran out of time on its way there and explored on,
  and five minutes later, in the mountains, had no water within 48 blocks. Now
  `fillBucket` with none in range says to go back to it, and the scripted provider walks back to it
  (`travelTo`) when it is 40 to 400 blocks off, at most twice in ten turns, before exploring at
  random (unit test; not yet in a live run). The same bot, later 9 blocks from cave water when its
  turn ran out ("call fillBucket('water') again to go on"), was sent exploring by the scripted
  provider, which read "took longer" from an earlier walk in the same message, and climbed 54 blocks
  out of the ground (fixed: a failure that says "again to go on" is never "nothing in range"; unit
  test; not yet in a live run).
- **Places and notes the model keeps**: `remember("base")` saves where the bot stands,
  `remember("iron", {x, y, z})` a position, `remember("plan", "text")` a note (up to 30 of each);
  `recall` and `forget` read and remove them.
- **Animals seen lately** (`src/bot/sightings.ts`, kept in memory only): every 2 s the cows, pigs,
  sheep, chickens, rabbits and goats in plain sight are grouped into spots 24 blocks across, each
  with how many were there and when. In plain sight means nothing solid between the bot's eyes and
  the animal (leaves and glass are seen through): the server sends animals through rock as well, and
  recording 45's bot, down a mine, spent four turns going back for chickens and a cow it could not
  have seen, the cow on the surface 80 blocks over its head. The prompt lists the nearest spot of each kind that is out of sight, and
  `goToSeen(kind)` walks back to it, as a player heads back to the flock they passed. Hunting, the
  bed's wool and the arrows' feathers try that before exploring at random. A spot the bot comes back
  to and finds empty is dropped, and any spot after 20 minutes.
- **Flags** that milestone checks need, such as `dragonKilled`: set when the dragon's death is seen,
  when the game sends the end credits, or when the bot goes from the End back to the Overworld.

### Reflexes

A second loop (`src/reflex/`) runs beside the LLM, with no model calls. Every 250 ms it reads health,
food, air, fire, liquids and nearby mobs, and starts the most urgent reflex whose trigger fires:

| Reflex | Trigger | What it does |
| --- | --- | --- |
| escape lava | standing in lava | scrambles to the nearest safe block (the next nearest if a push gets it no closer), then puts out the fire (water bucket at its feet, or nearby water). Floating in a pool whose rim is a full block over the lava (too high to climb out onto), it digs the rim's top block out first, at once: lava takes 8 health a second. With the way out a block or more below it (a step down out of a flow) and nearly over it, it lets go of jump and sinks onto it, and it heads for the middle of that cell (within 0.15 blocks, not 0.3: the bot is 0.6 wide, so further off it still reaches into the lava beside it). In the ender pearl stage a bot, jumping all the while, floated 1.5 blocks over its way out, 0.28 off its middle with lava in the next cell, and burned to death in 5 s with 4 pearls and 7 blaze rods; checked by unit tests only. It makes for a way out with no lava round it within 5 blocks, else within 8, else any; when lava has run into that way out since, or it gets there and is still in lava, it picks again from where it is (four times at most): side run 6's bot, in a Nether tunnel that lava was running down, made for the cell behind it, got there as the lava did, and pushed on at it for 2 s more until it died (the picking again is not yet checked in a run like that). It counts as out only with its middle over dry ground: in 1 of 6 runs of the lava-escape scenario without that, it stopped on the very lip, its middle over the lava, and stepped back in and died; with it, 3 of 3 passed, as did lava-lip, lava-pocket and lavafall-by-bridge (3 of 3 each). The lava blocks it touched are remembered for 10 minutes and walks keep 2 blocks clear of them |
| block lava | lava beside its feet or head, or just over its head (the cells it stands in are air, so lava level with them runs in; a mould's lava, a block lower, does not count; nor does flowing lava falling past its side with nothing under it down to the bot's floor, a lavafall beside a bridge, which goes on down and not in) | puts a block in each such cell, as a player does, and tries again any it had nothing to put a block against once the others are filled; failing that, steps away to dry ground with no lava beside it. Recording 39's bot took a bucket of lava from a pool while standing in a pocket at the pool's level; the pool ran back in and it burned to death in 3 s, losing its diamond pickaxe (see the lava-pocket scenario). A block put in a lavafall spreads it at that height: the fortress benchmark's bot (job762, run 3), on its own bridge one wide beside a lavafall, blocked the fall at head height, the lava spread over the bridge and into the walls the bot then put up round itself, and it burned to death 73 s into the run. In the lavafall-by-bridge scenario (a fall down a cliff face past the side of a bridge one wide, 12 blocks up), the code before blocked the fall in 2 of 2 runs, lava ran over the bridge and the bot went down to 1.3 and 2.3 health; the new code left it be in 2 of 2, no reflex fired and it lost no health. The lava-escape, lava-lip and lava-pocket scenarios passed on the new code (one run each) |
| unbury | its eyes or feet inside a solid block: sand or gravel that caved in on it while mining | digs the block out, with the right tool, and the next one that falls into the gap, for up to 8 s; under a column of sand or gravel, or where digging the block off its head would take longer than 1.5 s and stepping into the cell beside it less, it steps out sideways instead. Recording 58's bot, buried by gravel at y -35 with digging slowed, took 5 s over the one block on its head (20 health to 10) before it stepped out. In the `buried-slow-dig` scenario (mining fatigue for the slowdown) its head was in the gravel 0.3 s and 0.5 s in two runs; the code before took 3.3 s, digging the block first. Health shows nothing there: at full food, healing keeps up with suffocation |
| surface | head under water and air at 6/20 or less, or sooner the further away the air is: it finds the way out through the water (round the rock and under ledges, not as the crow flies) and starts with half as long again as that swim takes to spare, at about 2 blocks a second; 13/20 with no air within 16 blocks (a flooded cave: a player turns back at half the air bar) | swims that way, level under each ledge rather than pressed up against the roof (recording 28 drowned 5 blocks from open water under the rock roof of a lake, pushing straight at the surface; it had waited for 6 air there, the surface being close as the crow flies); with no way found, swims up, to the nearest air pocket, or back to where it last had its head out of water (air it knows is there), then to dry land. With no air found on the way up, the swim to the bank is the way out, so the walk's own guard (stop a route that runs under water as the air runs low) does not apply to it: in recording 26 it stopped that swim, jumped at a rock roof for the rest of the reflex's 30 s, and the bot drowned. Once its head is above water (or its air is back to 15), what is left is the swim to the bank, and a fight or a flee can cut in: recording 44's bot had its air back and spent 18 s trying to climb onto a bank 3 blocks up while a drowned hit it from 16 health to 0 at arm's length, never swinging back. In the `pool-drowned` check (air run down to 6 at the bottom of a pool whose banks stand 2 blocks over the water, iron sword and armour, a drowned put in beside it 3 s after the reflexes start) it killed the drowned in 3 of 3 runs, lowest health 18.5 each time; the code before went down to 4.5, 6.0 and 8.1 health, and in one run left the drowned alive. The seven other water scenarios (`sea-cliff`, `lake-overhang-drowned`, `steep-pool-low-air`, `open-sea`, `drowning-interrupts`, `steep-pool`, `drowning-waterlogged`) still pass. With its head out and no dry ground within 12 blocks, it looks for dry ground up to 10 blocks higher and climbs to it. Recording 57's bot, filling its bucket, dug down into a flooded cave and dropped into it through its own shaft, one block wide; the water's top lay a block under the rock beside the shaft, and the way out was up the shaft to its tunnel, 5 blocks over the water. It found no dry ground to swim to, came up for air in the shaft, handed back at 5 or 6 air (213 times of 217) and the action dived again: 217 times in 25 minutes. Now, under a rock ceiling, it sinks with sneak held until its eyes are below the rock, puts a block in the water there (clicking the rock's underside, which it can see from below), jump-places a block under its own feet, pillars up the shaft and steps off onto the first dry floor beside it. Where it is still not out, it takes a full breath before handing back. On a copy of recording 57's spot (its region files on a test server, the bot put in the water there with its gear, 6 turns) the code before was stopped for air in all 6 turns and never got out. Now it was out in 6 s, made the iron sword on the next turn and then 32 arrows, and was not stopped for air in any of its 8 turns. In the `flooded-shaft` scenario (a stone room flooded 4 deep, a shaft one wide up out of the water, a tunnel off it 4 blocks up, an iron pickaxe and 16 cobblestone) it was out in 5.4 s; the code before was still in after 60 s and 8 runs of the reflex. The eight other water scenarios pass on the new code as well |
| dragon head | in the End, the dragon sitting on the fountain or coming down onto it (its middle within 8 blocks of the fountain's), the bot within reach of its head or neck whichever way it turns (the head 6.5 blocks out, the neck 5.5, their boxes grown by a block: about 9 blocks from the fountain's middle, up to 3 blocks over its seat), and not right under its middle or 2 blocks below it (where `fightDragon` stands); not during `fightDragon`, which keeps out of that reach itself | walks out to about 15 blocks from the fountain (a spot 17 out, the walk ending a block or two short of it), on the bot's own bearing or the nearest one clear of the breath: a perched dragon turns to face a player within 20 blocks, its head and neck hit for 6 (3 through iron) twice a second, and then it breathes where it faces, a cloud 5 blocks round centred 2.5 blocks past its head, 14 blocks from the middle at most. A late-chain bot, walked by the enderman water reflex from under the perched dragon to a spot 5.7 blocks from its middle, was hit by its head 6 times in 3 s, from 20 health to dead (fixed, with the pour spot below; scenario `perch-head`, a live dragon on the fountain and the bot standing 6 blocks out: old 0 of 2, 5.6 s in reach, down to 2 health; new 3 of 3, under a second in reach, no health lost, 14.9 blocks out at the end and never in the breath; see Testing). Its first live run was in the tenth late chain: the bot 4.4 blocks from the middle at 5.9 health after four of the head's hits as it walked in (see `fightDragon`), out to 16 blocks in 2 s with no more lost; it ate, went back in, and the dragon died 3 minutes later. |
| enderman water | a water bucket carried, out of the Nether, on the ground and not in water or the dragon's breath, with an angry enderman within 6 blocks and either health at 14 or under or a second angry one within 12 (not while a skill fights endermen on purpose with health over 10); a spot to pour on: its own cell, or the nearest within 5 blocks (on its level, or a step up or down, with room to stand and no breath on it or on the way) that it walks to first, where water poured runs out all four ways round it (see below); with the dragon about, never a cell its head or neck could reach from the fountain, whichever way it turns (see dragon head), its own cell included | pours the water at its feet, as a player does with endermen upon them: an enderman will not walk or teleport into water, and the water runs out round the bot, so none comes within reach. It stays in it, looking at the ground (an enderman looked in the eye turns again) and eating while health is down and food under 18, until no angry one is within 16 blocks for 3 s, or one is left within 32 blocks (as far as one teleports) for 2 s and health is back to 19 (the fight reflex's then; a dragon bench bot left after 1 s, the second of two just gone out of a 16-block count, and both were on it again 3 s later, taking it from 20 to 10 health with a dragon fireball; fixed: the 32 blocks and the 2 s; not yet in a live run), 2 minutes at most, or until the dragon's breath comes (the breath reflex's then) or the dragon comes down on the fountain with the bot in its head's reach, and scoops the water back into the bucket (a late-chain bot, under the dragon sitting on the fountain in its fight, was walked by this reflex to a spot 5.7 blocks from the fountain's middle and stood in its water while the dragon's head took it from 20 health to dead in 3 s; fixed: scenario `perch-water`, the dragon there with no AI, so its head hurts nothing, and the dragon head reflex held off as the dragon fight holds it off: old 0 of 2, poured at its feet 6 blocks out and 29 s in its water in reach; new 3 of 3, poured 10 blocks out, never in reach), with the empty bucket put back in hand first if it ate (a bite takes the bucket out of the hand: in the second dragon bench run the bot left its water there after eating, and dug nooks against the next endermen for want of it; fixed, with `enderman-water-eat` in the reflex checks, the same as `enderman-water` with cooked beef to eat while it waits: in it the bot kept its bucket, 4 runs of 4, eating 2 or 3 times; the check does not show the bug, though: the code before the fix kept its bucket too, 2 runs of 2, and passed 1, the other run losing 9.7 health in a fight with one enderman). Water looks along its own level for a way down, from each cell beside it up to 4 blocks on, and if it finds one it runs only toward it. In the first dragon bench run with the perch fix below, the bot poured on a slope: the water ran down it, the cells beside the bot stayed dry, the current carried the bot 6 blocks down out of it, and two endermen hit it from 15 health to dead in 30 s. So a spot counts only with no way down within 5 blocks along the level, open ground the water stands on (or a wall two high) in the 8 cells round it, and no one-high step in the ring two cells out: an enderman reaches about 1.43 blocks from its middle along each way, and one standing on the edge of such a step reached a check bot in the middle of its cell, over the water, three times in 48 s. While in the water it keeps to the middle of its cell, walking back in after a hit's knock-back; up in the air over its water it is not out of it (a dragon bench bot, lifted a block by an enderman's hit just as the water went down, took that for being carried out and picked the water up, and two endermen took it from 19 to 8 health; fixed: only off it across, more than a block below it, or standing more than a block above it; scenario `enderman-water-lift`, the bot put 3 blocks up over its water once it stands in it; old 0 of 2, one of them killed by the endermen, new 3 of 3) (fixed: the walk over to such a spot, the 5-block look and the step ring; scenario `enderman-water-slope` in the reflex checks, the same as `enderman-water` with the ground a block lower from 2 blocks off on one side and the endermen at its two other sides: old 0 of 2, both died; new 3 of 3, one hit each, as it got to its spot. On the way there: a first version that looked 4 blocks for a way down died 3 of 3, its water running one way only and the current in its own cell carrying it off; with the 5-block look but no step ring it passed 2 of 3. `enderman-water` and `enderman-water-eat` passed after it too, 1 run each). An enderman stays angry at a player it can see (only daylight, in the Overworld, makes it lose interest), so a fixed wait is no use: the first live check left the water after 40 s with both endermen still angry 6 blocks off, and was hit as it scooped the water up. One action, so it works with them at its side, where a nook takes too long to dig and a pillar is no use (they teleport up beside it). In the first run of the dragon fight check, two angry endermen came on the bot at the start, in full iron armour and with a water bucket carried; the dragon's breath cut its fight short and the pillar it tried was refused with an enderman in the cell, and it went from 20 health to dead in 10 s. In the live check (`enderman-water` in the reflex checks: full iron armour, 16 health, two endermen turned on the bot 1.6 blocks off), the code before the reflex fought them, dug at a nook and fled, and died, 2 runs of 2; with it, the bot poured the water within a second and lost no health, 3 of 3 (with the 40 s hold, 2 of 3: the third was hit as it scooped up). |
| enderman nook | an angry enderman within 16 blocks but more than 3.5 away (6 at health 8 or less, 8 at 6 or less: digging takes 2 or 3 s, an enderman 4 blocks off is on the bot in under a second, and at 6 two hits kill; one at 4.2 blocks took a bot that started on a nook from 6 to dead in a second, and one 4 blocks off a bot at 8 health took it to 0.35 in 2 runs of 7), health 14 or less, nothing else on it, on the ground, not in the dragon's breath (the leave-breath reflex first, which this outranks: a dragon bench bot at 6 health, walking out of a fireball's cloud, was stopped there to dig in, and the cloud took it to 0.6 in 2 s; fixed, and the same for the hide reflex; scenario `enderman-in-breath`: old 0 of 2, new 2 of 3. In the run that failed, the nook reflex began before the cloud was seen and dug in inside it; so now, in the breath, the leave-breath reflex stops a nook or a hide reflex already under way too, until its walls are up; 2 of 3 since, and in the third it stopped the nook reflex in its first second and was out in 2.0 s), and not with the dragon within 10 blocks while the enderman is more than 8 off (the dragon first: a late-chain bot, just hit three times by the perched dragon as it stepped out of its head's way, 20 health to 12, was stopped 5 blocks from it to dig in from an enderman 13 blocks off, and two more of the dragon's hits as it dug and then the breath took it to 3.8; fixed; unit test. The two late chains on it since ran the nook reflex once each: the eighth from an enderman 14 blocks off, just after the dragon, flying low 22 blocks from the fountain, had hit the bot twice (the water reflex took over a second later), the ninth from one 4 blocks off) | digs the nook `huntEndermen` fights from (into a hillside at its own level, or a pit three deep with a tunnel two high off its bottom; see below), or steps up to 4 blocks to room for one, and fights the enderman from its end. An enderman can take a roof block of the nook and drop in beside the bot: the fight from the nook stops at 8 health then, and the reflexes no longer count the bot safe in its nook, so it fights the enderman where it stands (before, it was left standing there until it was killed). On Easy one took a bot from 11 health to dead in about 3 s in the open, and running is no use against a mob that teleports. Where there is no room for a nook (a fungus cap one block thick with another cap 3 blocks over) and health is 12 or less, it walls itself in instead (see hide). Once in the nook it digs out any dirt, grass, sand or nylium over the tunnel and puts in a block an enderman cannot take (netherrack, cobblestone): in a dirt hill one took a roof block, stepped into the tunnel, three high by then, and killed the bot at its end. Not while a skill is fighting endermen with health over 10, or for 20 s after it found no room |
| hide | health 4 or less with mobs on it, or 6 or less after running away didn't shake them; against blazes or ghasts (they shoot from the air, so running in the open only gives them more shots), three of them at once, two with health under 14, or one in sight within 22 blocks with health 12 or less (a bot at 14 health, alight, fought two, walled in only at 8, and burned to death inside); three wither skeletons within 8 blocks at any health, two with health under 16 or a blaze about (health counted in hits of 2.5, a wither skeleton's hit through iron all over on Easy: in less armour, or on a harder difficulty, the same health is fewer hits and counts for less, and the fight reflex takes on two only at 14 counted that way; fixed: side run 13's bot, at full health in an iron chestplate and boots only, where a hit takes 3.9, fought two, walked into them, was hit to 12.5 in a second, could not build up with one in its cell, ran, and was dead 19 s later; scenario `wither-pair-light`, old 0 of 2, built up only after two hits, down to 8.2 both times, new 4 of 4, built up before they reached it three times with no health lost and after one hit once, down to 12.1; 11 other wither skeleton and pillar scenarios run with it: 11 of 11), or one with health under 10 (the withering still to come counted), or under 14 before it has begun to fight that one (fixed: recording 86's bot, at 10 health with no helmet, turned to fight one 4 blocks off, a second came, and it was dead 3 s later; scenario `wither-one-mid`, old 1 of 3, down to 3.1 twice, new 3 of 3, no health lost), and with a blaze about as well, health counted in hits as for two (fixed: since the code of 17 December 10:30; recording 89's bot, at 13 health in a gold helmet and an iron chestplate, was fighting a blaze 2 blocks off on a fortress bridge when one came along it; it ran, the blaze after it, shooting, the skeleton caught it, and it was dead 5 s later; scenario `wither-blaze-bridge`, old 2 of 3, down to 8.6 and 5.7, new 5 of 5, up before the skeleton reached it, never under the 15.5 it started at; not yet in a live run): they can't be outrun, so it builds up out of their reach, even with one blaze about, or two with two or more wither skeletons and no ghast (a bot at 7 health fought one, ran at 5 and died running; recording 49's bot, with a blaze in the air near by, ran from three, was caught and died); an angry enderman within 6 blocks at health 8 or less (8 at 6 or less), at once, without running first (it is not left for the nook: there is no time to dig one); a horde on the ground, five or more zombies, skeletons, spiders and the like within 8 blocks, at any health, while the nearest is still 2.5 blocks off, or once running from them has failed (a bot that ran from five at night was caught by ten, waited for 6 health to hide, and fought them from 14 to dead in 7 s with 145 cobblestone on it); piglins, piglin brutes, hoglins and zoglins count two each toward those five, so three of them are a crowd to go up from (fixed: since the code of 17 December 13:00; side run 18's bot, at 20 health in an iron chestplate with an iron sword and a shield and no gold on, fought three piglins one at a time; two hoglins came 4 s in, it ran at 13.6 health with four on it, was hit to 7.6, could not build up with a piglin in its cell, and was dead 10 s after the fight began; scenario `piglin-hoglin-pack`, old 4 of 5 alive (lowest health 7.4, 17.1, 3.5 and 4.8; the fifth dead 15 s in), with this rule alone 4 of 4 (13.1, 16.1, 9.3 and 14.1), each still up its pillar 90 s in with the crossbow piglin alive, which the get-down below sees to; not yet in a live run); at any health over 6, once a run in the last 20 s got nowhere (under 2 blocks in it, or given up on the spot while being hit) and an archer that has hit it is still on it: arrows find it where it stands, so it digs or walls in (not a pillar, which only lifts it into their sight). Recording 59's bot, three minutes in with a wooden pickaxe and no weapon, dug into a cave's roof and dropped 5 blocks into it, skeletons and creepers about; it ran on the spot nine times in 2 minutes ("could not move from here"), from 20 health to 4, and a creeper blew it up there. What held it there is not known (the blast took the ledge away; a failed path in a run now goes into the debug log). In the pit-pinned-by-archers scenario (a 5 by 5 pit walled with bedrock, two skeletons shooting in from the rim, a creeper held still on it, a wooden pickaxe and 2 dirt) the code before ran 13 times in the 75 s, 11 of them under 2 blocks (one ending with recording 59's note, "could not move from here, but they could not get at the bot either"), went from 20 health to 14, and never dug in (1 run of 1); now it dug in 13 to 24 s in, at 19 or 20 health, 4 times in 4 | digs a covered 1x1 hole three deep if it can finish before any mob gets there (otherwise they drop in after it); with melee mobs closer than that, jump-places three blocks straight up instead, out of their reach (four against a wither skeleton, whose jump reaches the top of three; five against an enderman, where there is room: see raise pillar). Where the ground beside the pillar is higher than its foot (a step, a ledge, a block jutting from a cave wall), the pillar goes as high over that ground (for mobs that walk, ground a step up at most: the top of a wall beside the bot is none they get onto, and a test bot cornered by a fortress wall four high had the pillar turned down as too high to build, and died), and against zombies and the like one block more: a zombie's reach does not grow upwards, but its jump lifts it about a block and a quarter, and off flat ground beside a 3-block pillar it gets a hit in now and then (raise pillar then adds a block). Where a roof leaves no room for that, it does not pillar there against them. Recording 45's bot died like that: at 10 health after four runs from creepers and others, it built 3 blocks under a cave roof with a block jutting out 2 up beside it, and a zombie on that block hit it from 8 to dead while it ate twice on top, with no room to build higher. The pillar-cave scenario copies that cave into the arena block by block (two zombies, health 10, food 0, two cooked beef): the code before died there 3 times in 3, hit 4 or 5 times on top; now it lived 6 times in 6, ending on 6 to 8 health, each time hit once on top before it raised the pillar to 4. A mob pressed against the bot can stand in the cell the pillar's first block goes in: it is hit back and the block tried again, up to three times. Each block goes down with the look snapped onto the spot, not turned to it: mineflayer's `placeBlock` turns the head 0.15 rad a tick, and over the centre of the block below the way to face can be half a turn off, so the first block went in after the bot had landed back in the cell, and the server refused it, in 56 of 88 pillars (while it tried again, two wither skeletons walked into the cell, and a bot that started at full health went down to 2.5 and died); snapped, 0 of 24. Digging the hole instead, once a block is refused, was tried and dropped: a mob at the bot's side drops into the hole after it before the roof is on. Against an enderman at its side, the hole after one refused block killed the bot 3 times in 3, and the hole first 3 in 3, while the pillar went up 16 times in 16; even the hole only for a blocker with no mob to be seen in the cell killed it under zombies and wither skeletons, as the server sees a mob in the cell a moment before the bot does. Where no hole can be dug and blazes or ghasts are shooting (a fortress bridge over the lava sea), walls itself in where it stands: blocks on all four sides at feet and head height and a roof (their fireballs break no blocks), taken down again on the way out. On a perch one block wide (its own tower, a bridge one wide: two sides or more open at its feet over a drop of 5 or more) with a blaze within 32 blocks or a ghast within 64 in sight, it walls in at any health: one hit's knock puts it over the edge. A ghast counts only if it could have the bot for its target: the game's ghasts take a player for their target only in their sight and within 4 blocks of their own height, keep one they can see up to 100 blocks off, and shoot only at it; so a ghast counts once seen level with the bot (5 blocks, a block's margin) and in its sight since (up to 5 s out of it), or seen charging at it, or with a fireball its way in the last 30 s. Recording 89's bot, on its own bridge one block wide by a fortress, was walled in 13 times in 14 minutes for ghasts 17 to 64 blocks off, its code digging out after each 30 s wait, and not one fireball came its way. In the ghast-target scenario (a live ghast that cannot be hurt, held 30 blocks off a bot on a platform) no fireball came in 45 s with the ghast 10 above the bot, 8 came in 25 s with it 1 above, and 10 in 30 s with it back 10 above, as it kept the bot it had taken, 2 runs of 2 and 2 more since with the same counts, each fireball from a ghast the reflexes had seen level with the bot. In the bridge-ghast-above scenario (the agent's code walking 18 blocks along a bridge one block wide, 26 over lava, a ghast without AI 14 above it and 35 off, in sight) the code before walled in at once, 2 of 2; now it walked on to the far end, 3 of 3 and 2 more of 2 since, and so with the ghast 12 below (old 0 of 1, new 2 of 2 and 1 more since), and with it 2 above it walled in as before, 2 of 2 and 1 more since (fixed: since the code of 17 December 15:10; scenario `bridge-ghast-above`, old 0 of 2, new 5 of 5; not yet in a live run). The reflex scenarios that wall the bot in for a ghast (`tower-ghast`, `tower-ghast-ahead`, `tower-ghast-gone`, `tower-ghast-bow`, `perch-walls-twice`) now put it 3 above the bot, where it can take the bot for its target, not 6 or 8 above; `tower-ghast` (2 runs), `tower-ghast-ahead` (2 runs), `tower-ghast-gone` (1 run) and `tower-ghast-bow` (1 run) pass so, and `perch-walls-twice` as Testing says. A stage bot on its tower toward a fortress floor, 33 blocks over the lava sea, was hit there three times by a ghast and set alight by a blaze 23 blocks off, then knocked one block sideways at 12 health, and fell into the lava. In the tower-blaze scenario (a tower one block wide and 26 high over lava, full health, one blaze 23 blocks off) it walled in 7 times in 7 (3 with a bow, then shooting from the walls; 4 without); the code before was not knocked off in its 4 runs either (it shot the blaze down, or took at most 4 health in 40 s), so the scenario shows that the walls go up, not the fall they stop. With only blazes in sight (no ghast), not over a fall it lands from: firm ground no more than health − 7 blocks down (10 at most), with no lava, fire or magma on the way down or at the bottom, a fall that leaves it 10 health or more. A blaze stage bot on its own bridge one wide, 7 to 9 blocks over a fortress floor and 4 over the spawner, was walled in there at full health each time a blaze came into sight, 6 turns in a row: it shot 15 blazes from those walls, their rods lay on the floor below, and each walk down for them was cut short within 2 to 6 s by the walls going up again; no rods (fixed: perch walls only over a fall it would not land from when only blazes shoot; scenario `blaze-spawner --case perch`, old 1 of 1 with a result, new 3 of 3, both passing, the old code walled in on the perch 2 and 3 times with its first rods at 343 and 205 s, the new code never, its first at 17, 53 and 117 s; not yet in a live run). The walls go up there whatever the shooter's distance: the other rules for walls count fireballers within 24 blocks, and a stage bot on a bridge one wide, a ghast 51 blocks off, had the hide called and then turned down in its run for want of a plan. And they stay up while a ghast is within 64 blocks (one that could have the bot for its target, as above) or a blaze within 32, seen or not, for up to 3 minutes: another stage bot's came down at full health 30 s after they went up, a ghast 23 blocks off; it was hit a second later and fell 38 blocks into the lava. In the tower-ghast scenario (the same tower, a ghast without AI 32 blocks off) it walled in and the walls were still up 45 s later, 2 times in 2; the code before did not wall in (1 of 1). Nor do they come down the moment the last one is out of range: they stay up 20 s after one was last within it. Recording 55's came down 4 to 27 s after they went up, five times in 3.5 minutes, a ghast hovering 41 to 64 blocks off, and its turns got nowhere; in the tower-ghast-gone scenario (the ghast gone 8 s after the walls went up) they were still up 20 s later 2 times in 2, and down on the code before (1 of 1). The one they went up for counts as within range from the moment they are up, though it has drifted just past: a bench bot walled in for a blaze 32 blocks off had them down again 2 s later with it at 33, and walled in again 4 s after that at 31, its next turn cut short at once (fixed; scenario `perch-edge`, the blaze moved from 28 to 33 blocks off as the walls go up, old the walls down 1 s after they were up in 2 of 2, new 21 s in 3 of 3; not yet in a live run). When they come down on such a perch, the side blocks out over the drop stay up, with the block put under each to place it against, and the next walling finds them there. Recording 72's bot, on a bridge one wide 8 blocks from a blaze spawner, took its walls down five times in 11 minutes and put them up again each time; the sixth time it was out of blocks and left a gap, and it burned to death among 15 blazes with 3 cobbled deepslate and 2 wool left. Each time it dug out the blocks under the side cells as well, so the side cells fell, and a block dug out over the drop falls into it (netherrack dug by hand drops nothing at all) (fixed: the side cells and the blocks under them stay up; perch-walls-twice, a bridge one wide 27 blocks over lava, a ghast 32 off, walled in twice with 64 netherrack and the walls taken down in between: by hand the code before lost 24 netherrack and left no side cell standing, 3 runs of 3, and now 12 went, 6 of them still standing as walls, 2 of 2; with a stone pickaxe the code before lost 6 and 9 and left none standing, 2 runs, and now 8 and 7 went, 6 of them still standing, 2 of 2; the second time it was not walled in again: the walls go up on a perch with two sides open at its feet, and the six left standing closed them). With a bow and arrows, health 14 or more and only blazes about, it walls in like that even where a hole could be dug: a hole only waits them out (a bot at full health dug in from three to five blazes five times in two and a half minutes, came out to them each time, and killed none), while from walls it can shoot through a window (see fight from cover). The same against endermen alone where neither a hole nor a pillar fits (an enderman cannot see the bot in there, and melee needs sight). Against an enderman the walls are of blocks it cannot pick up (netherrack, stone, cobblestone before dirt or sand) and the side facing it goes up first. A mob standing in a wall cell is hit back and the block placed the moment it is out of the cell, up to three tries (with the block placed 60 ms after the hit, both cells of one side stayed open in 5 of 7 tries on a fungus cap with an enderman coming; placed once the cell is clear, none in 5), and the bot steps to the middle of its block first. Comes back out at health 14 (or after 90 s, if health is at least 8 or it is day) once no mob is within 8 blocks and no blaze or ghast within 20 (below health 14, no polar bear, wolf, iron golem or other hard-hitting neutral mob either), or at full health after 30 s (after 90 s with four or more blazes and wither skeletons together within 20 blocks of its walls or hole: `killBlazes` tunnels off from them first, see there). Wither skeletons count in that crowd since recording 55: its walls came down at 19 health 30 s after they went up, with two blazes and two wither skeletons outside, and it went from 19.7 to 6 health in 3 s and was dead 13 s after the walls came down. In the Nether the other mobs that come at the bot count in it too: skeletons, piglin brutes, hoglins, zombified piglins after it, and magma cubes (half for a small one, none for a tiny one). Side run 10's walls came down at full health 30 s after they went up, with 2 blazes, a skeleton, a zombified piglin that had hit it and magma cubes outside, and it was dead 17 s later. At 6 health or less it also stays in while an archer is about, until none has been within 24 blocks for 20 s (for up to 5 minutes in all): recording 42's bot, in its hole at 3 health by day with no food, came out once the skeleton was past 16 blocks, the distance it looked within then, and was shot dead 16 s later with the skeleton 5 to 7 blocks off. In the hole-archer-steps-back scenario the skeleton steps back to 20 blocks, then to 28, then comes back to 12, 10 s or less at each: the code before came out at the first step (1 of 1); now it stayed in throughout, 3 of 3, and came out 23 s after the kill. So it does at any health in a hole it dug because it could not run from the arrows: in the pit scenario the first try at that came out at once at full health, the skeletons on the rim more than 8 blocks off, past the 8 counted as close. Now it stayed in 40 s with them about and came out 22 s after they were killed, 4 times in 4. In the Nether with nothing to eat and food under 18 it comes out after the 90 s at any health, once nothing is near: no day comes there and health never will. Up its pillar with only mobs that shoot about (a piglin's crossbow, a skeleton; no blaze or ghast within 64 blocks), healed to 18 or more 30 s after it went up, it comes down to them rather than stand up there behind its shield (see `shield on pillar`). Getting down, it digs out its own blocks from the top while each takes 2 s or less to dig; else it steps off the side, as a player does, at a walk, for a drop of 3 at most, or more with 12 health or more left after the fall. While it is on its way down (within 2.5 blocks of the pillar and not yet at its foot) fight, flee and the shield wait for it, unless a mob that reaches up is on it; if it is still on top when that ends, the pillar stays its shelter and it tries again 10 s later. The pathfinder counts its drop limit (3) to the block landed on, not to the feet, so it never stepped off a pillar three high on its own: a test bot up one from a piglin pack, with no pickaxe to dig it out, went sideways along its top, the fight took over up there, and it stood on top with no shelter for the next 60 s, shot from 19 to 13. And the pathfinder jumps where a jump reaches the path, sprinting or not: a jump off the top made it a fall of 4, a health point, in 3 of 8 test runs, and with sprinting off once more in 5 (4.3 blocks); now jump is held off while it is at the top's height (fixed: since the code of 17 December 13:00; scenario `piglin-hoglin-pack`, 17 runs, none with a fall: in 16 all five were dead 21 to 41 s in, the bot never under 15.7, and in the seventeenth, healed only to 17 in the 90 s, it stayed up behind its shield with the crossbow piglin alive, never under 15.7; not yet in a live run). Far from the portal it came through (over 64 blocks) with less food than the way back takes (16 points, a point more for each 16 blocks past 64, 48 at most; see `back for food`), it no longer keeps camp walls by a spawner (see `killBlazes`), and the agent waits 30 s for such walls, not 2 or 5 minutes, before its next turn. Recording 88's bot, 600 blocks from its portal, walled in 2 blocks from a spawner at 58:28, fought from the walls as a camp and ate all its food there in 4 minutes, 60 points (a cooked mutton, six cooked chicken, four rotten flesh and a raw chicken); sent back for food at 12 health with nothing left to eat, it was walled in twice on the way and burned to death at 66:57 (fixed: since the code of 17 December 06:31; scenario `blaze-spawner --case open --sword --food 6 --way-back 40`, see Testing, old 0 of 2, new 2 of 3; not yet in a live run). That was so already, as mineflayer reads the Nether's time as day (a 26.1 server sends it no clock for it); the rule keeps it so if that changes, and the nether-no-food-comes-out scenario (a pillar, health 4, food 17, no food, the zombies gone, at midnight) checks it: out 85 to 93 s after the zombies went, on the code before and after. Recording 43's bot, walled in at 0.4 health by a fortress, stayed in for the right reason: a blaze 28 to 31 blocks off. Up a pillar in the Nether with a ghast within 64 blocks or a blaze within 32 in sight of it, and no mob that hits at its foot, it comes down at once and digs a covered hole there (walls and a roof where it can't): up there nothing stops a fireball, and a fire on a pillar can't be stepped out of. Not with angry zombified piglins within 16 blocks, at its foot or not: they come at it as one from wherever they are, and for a blaze it walls in on top instead (see `hide`). Side run 13's bot, up its pillar by a fortress from a pack of them after one of its arrows at a blaze hit one, came down for a blaze 24 blocks off with one of them at the pillar's foot that had last hit it 16 s before (a zombified piglin counts as a mob that hits for 8 s after its last hit); they were on it as it came down, and it fought and built up again at 7 health. It came down a second time for a blaze 26 blocks off, was hit within 3 s, ran 15 blocks, was set alight by the blaze, and died there 18 s after coming down (fixed: walls on top with angry zombified piglins about; scenario `pillar-piglin-blaze`, old 0 of 2, new 3 of 3). Recording 40's bot, up a pillar at 3 health after an enderman, had eaten back to 9 when a ghast set it alight up there, and burned to death. In the pillar-ghast scenario (health 4, food 17, so it can't heal, a ghast 21 blocks off once the zombies are gone) the code before died on the pillar in all 3 of its runs (one of them with the bot healed to 13 before the ghast came); now it came down and dug in 3 times in 3, and sat out the ghast in its hole at 4 health, not hit once. That get-down is not cut short for a bite: in a later run of the same scenario eat (rotten flesh) took over 2 s into it, left the bot on a stub of its pillar with its cover dropped, and nothing got it into cover in the next 45 s (fixed: eat waits till it is in its hole; scenario `pillar-ghast`, old 1 of 2, new 3 of 3). Up its own pillar with a blaze within 24 blocks in sight, at any health, it walls in on top of the pillar: a box of 14 blocks, its sides on blocks put against the pillar's own (a unit test checks the plan). With angry zombified piglins within 16 blocks it does so for a blaze out to 32 (see the `dig-out` row). The walls stay up as walls on a one-wide perch do, while a blaze is within 32 blocks, seen or not, for up to 3 minutes; then they are taken down whole, their blocks falling, and the bot stands on its pillar again. Recording 81's bot, up 5 blocks from four wither skeletons at a fortress at 16 health with a blaze 15 blocks off, was alight from its first second up there; it hit three of the skeletons dead from the top as more came on, ate twice, and burned to death 27 s after it was up (fixed: the walls on top; scenario `pillar-blaze`, in the Nether on fortress bricks, four wither skeletons on the bot and two more every 10 s for 30 s, a live blaze 15 blocks off, the bot at 19 health with food 17 in iron armour and a gold helmet: the old code lived 3 of 3, but at 7.7, 2.3 and 6.9 health at its lowest and set alight 2 to 4 times; new 3 of 3, walled in 3 to 4 s after it was up, never set alight and never under 19). Up its pillar with an archer (a skeleton, stray, bogged, parched or pillager, or a piglin with a crossbow) shooting at it, and no shield and no bow with arrows to answer it, it walls in on top too, the walls on the archer's side first (a unit test): with neither, standing up there, it is shot until it is dead. The walls stay up while an archer is about; healed to 18, 30 s or more after it went up, it takes them down and comes down to the archer, as a bot with a shield does (see `shield on pillar`); that last is the rule, not yet seen in a test (fixed: since the code of 17 December 13:00; scenario `pillar-archer-no-shield`, the bot at 12 health up a pillar from two zombies and a skeleton 8 blocks off for 25 s, now with 32 cobblestone, not 16, for the walls: old 1 of 4 alive, down to 5.5, three shot dead; new 4 of 4 walled in, losing 0, 0, 0 and 2.5 health; `pillar-archer`, the same with a shield, 2 of 2 still on the pillar behind it, no health lost; not yet in a live run). In those walls, mobs on foot below that neither climb nor shoot (wither skeletons and zombies; not spiders, skeletons, piglins with their crossbows or drowned with their tridents) keep no window shut and no sword fight from cover off, as they can't reach it up there. The `wither-trio-blaze` scenario (a walled yard of nether bricks in the Nether, three wither skeletons walking up, a blaze held still 6 blocks above the bot and 8 off, the bot at full health in iron armour and a gold helmet with a sword, a bow and 25 arrows) last passed on 13 December; with the walls on top (the code of 16 December 05:44) the bot built up, walled in for the blaze, kept its window shut for the skeletons at the pillar's foot, 4 blocks off, and killed none of the three in 80 s (fixed: such mobs keep no window shut; old 0 of 2, new 3 of 3: the blaze shot dead from the window, the walls taken down and the three hit dead from the top within 62 to 65 s, never under 20 health; 10 other pillar, window and wither skeleton scenarios run with it: 10 of 10). Its kit now has an iron pickaxe, as a bot in a fortress carries: with none, the window took 18 s to cut by hand and the walls 43 s to take down. Not against creepers (unless a run has just got nowhere and a covered hole can be dug there, as in recording 59 above), nor (but in a horde) spiders or archers in sight: in a horde, on the ground they are all on it, up there only those two. Two melee mobs or more within 10 blocks on it at health 8 or less: cover at once (a hole, walls, or up out of reach), not a run: on the fortress benchmark a bot at 8 health, alight, with zombified piglins after it, went from fight to flee and back until they killed it. In the piglin-chase scenario (health 8, iron sword, shield, gold helmet and iron armour, three zombified piglins angered 10 blocks off) the code before was alive after 40 s in 5 of 8 runs, the code now in 8 of 8; the new rule fired in 1 of those 8, so chance may account for part of the difference. A mob it ran from at low health that is after it again within 20 s also sends it into cover (not yet seen to fire). The 9 other low-health and crowd scenarios passed with these One piglin is enough for that, where the bot wears no gold (see the note on neutral mobs below): it runs as fast as the bot. In the `piglin-low` scenario (6 health, a stone sword and 32 cobblestone, no gold on, food 17 so no healing, a piglin with a golden sword summoned 7 blocks off), the code before took no notice of the piglin until its first hit, 2.7 s in, and of its 2 runs one bot died and the other was hit to 1 health. Counting piglins as threats but running first, the bot ran 5 blocks and was clear, the piglin came on after it, and it was hit to 1 health while building up, 3 runs of 3 (it then killed the piglin from the pillar). Running on until the piglin was 20 blocks off instead was tried and dropped: the bot ran 44 to 47 blocks in 12 s with the piglin about 5 blocks behind it the whole way, and 2 of 3 died building up at the end. Now it builds up at once (0.2 to 0.3 s after the piglin appears), takes no hit, and kills the piglin from the pillar at 6 health, 3 runs of 3 |
| fight from cover | walled in (see hide) with blazes within 24 blocks (32 in walls on a one-wide perch, where a blaze can knock it off) or a ghast within 48, and nothing else within 10 (a tiny or small magma cube or slime aside, and in the walls on top of a hide pillar mobs on foot below that neither climb nor shoot: see hide; the window is shut for anything that walks within 8, below, so none is opened for one about to come that close), healed to 16 or more, not alight, 3 s or more after the walls went up, with a bow or crossbow and arrows (in walls on a one-wide perch, with no arrows, 8 or more snowballs) | opens one wall block (not where lava lies outside it): the one, at eye height or at the feet, through which a line from its eye reaches the nearest blaze or ghast with nothing else in the way, or with none the one at eye height on the side facing it. It shoots through it, or throws snowballs through it with no arrows left (the sword for one within reach), and moves the window as they move, at most every 3 s. Shuts it at under 12 health, or under 16 while it burns (a blaze's fireball sets it alight for 5 s, which takes about 4 more after the hit, and nothing puts the fire out in the walls: in the `window-crowd` scenario, eight blazes round its walls, the code before killed all eight each time but shut its window at 9 to 11 health and burned on down to 11.4, 7.6 and 9.3, 0 of 3; now all eight killed and never under 12, the lowest 18.4, 12.9 and 13.2, 3 of 3), when anything that walks and is a threat to it comes within 8 blocks (a zombified piglin only once it has turned on the bot: a test bot's window was shut 83 times in 18 minutes for one wandering 2 to 4 blocks off, without a shot; not a tiny or small magma cube or slime, hit with the sword if it comes within reach), after 8 s with none within reach of the bow, or 15 s with none in view from the window (30 s for ghasts alone, which float in and out of view; counted from when the window is open, since cutting one takes seconds), or after 60 s, or once nothing is left to shoot or throw. A blaze that can't see its target doesn't come after it, so opening the roof of the shelter instead drew none of four in 60 s; through a window, in the blaze arena, a bot shot 13 dead in five fights and lived (see Testing). Ghasts: recording 54's bot, on a bridge one block wide with a ghast 19 to 32 blocks off, waited in its walls 2 minutes at full health each time, went on one block at its next turn and walled in again, three times (6 minutes, 3 blocks). In the tower-ghast-bow stage (the perch walls on a tower 27 blocks over lava, a live ghast 25 blocks off) the ghast was killed from the window in 4 runs of 4, 6 to 41 s after the walls went up; with the window always on the side facing it, in 2 of 6 (in the three others that logged where it was, it floated 9 blocks above or 16 to 26 below, out of that window's view); with no window fight for ghasts, 0 of 1. Recording 72's bot, at full health in walls on a bridge 8 blocks from a spawner for 15 minutes (taken down and put up again five times), with a bow and 25 arrows, opened no window while 3 blazes became 15: anything else within 16 kept it shut, and its world, saved halfway through, had a skeleton 12 blocks off, a hoglin 10.5 and a wither skeleton 14 (fixed: 10 blocks; window-far-walker, three blazes, a skeleton 12 blocks off and a wither skeleton 13 off and 5 below, old no window in 30 s in 2 of 2, new a window within 3 s and 4 to 8 arrows shot in 3 of 3; window-near-walker, a skeleton 6 blocks off, keeps it shut, new 2 of 2, old 1 of 1). Recording 74's bot, crossing on its own one-wide bridge 32 blocks over a fortress's floor, walled in 8 times in 12 minutes for a lone blaze hovering 26 to 32 blocks off (once for a ghast 45 off), going 16 blocks in all between them; its one window fight with the blaze ended after 8 s without a shot, the blaze past 24 blocks (fixed: 32 in perch walls; scenario `tower-blaze-far`, old 0 of 2, new 3 of 3). Recording 77's bot, its arrows gone and 39 snowballs in its bag, was walled in on its own one-wide bridge 32 blocks over a fortress's floor 10 times in 6 minutes for blazes 18 to 32 blocks off, and opened no window, as the fight from a window was for a bow and arrows only; the last 8 walls were a block or two apart, and it went on so until it had 9 blocks left, too few to wall in by the spawner (fixed: snowballs from perch walls; scenario `tower-blaze-snow`, old 0 of 2, new 3 of 3). Bench job1254's bot, walled in by a spawner with 8 to 16 blazes round it and a small magma cube 7 to 8 blocks off, had 89 window fights in 7 minutes, each ended at once by that cube (85 with no window opened, 4 shots in all), while a rod lay 4 blocks off until it was gone: the reflex starts a fight with a tiny or small cube about, and the fight shut its window for it (fixed: the fight lets such a cube by too; scenario `window-small-cube`, old 0 of 2, new 3 of 3; not yet in a live run) |
| strike from cover | walled in (see hide) with no bow and arrows (nor, in walls on a one-wide perch, 8 or more snowballs: see fight from cover) but a sword or axe, health 12 or more (14 if alight), 2 s or more after the walls went up, nothing but blazes, ghasts and tiny or small magma cubes or slimes within 10 blocks (as for fight from cover, mobs below the walls on top of a hide pillar aside), and a blaze or such a cube within sword reach of the walls | opens the wall block facing it and hits it with full-strength swings (the most hurt blaze first, then the cubes, which die to one hit; a jump hit, a critical, where the roof allows), keeps the shield up at the window between blazes, and shuts the window when none is in reach (60 s at most). This is how a camp by a spawner with no bow fights (see `killBlazes`). Until the cubes were let in, any of them within 16 blocks kept the windows shut: in the arena (`open --sword`, below) a bot in camp walls by the spawner struck no blaze in 8 minutes, two of them 2 to 3 blocks off and a small magma cube 2.4 blocks off as the walls went up |
| strike a fireball | a ghast's fireball within 4.5 blocks of its eye and coming at it (not wide of it by over 3.5 blocks, nor going away); any time the reflexes are on, whatever else is running | looks at the ghast that shot it, from where the fireball will be a tick on, and hits the fireball, as a player does: struck, it flies off the way the player looks, and one that hits the ghast kills it. Between the server's updates of a fireball's position, where it is comes from how one flies (straight on, starting at 0.1 blocks a tick and gaining speed). In the ghast-strike stage (a bot in the open on a platform 5 wide, 26 blocks over lava, with an iron sword and no blocks, a live ghast 22 blocks off) it struck 9 of the 10 fireballs that came at it, 7 were seen to turn back, and the ghast was dead in 3 runs of 3 (after 3, 11 and 26 s), the bot losing no health; with the strike turned off the ghast was alive after 60 s in 2 runs of 2, and both bots were knocked off into the lava (8 and 13 fireballs) |
| dash for a rod | walled in (see hide) at 18 health or more, not alight, 3 s or more after the walls went up, nothing but blazes within 10 blocks, and a blaze rod lying within 8 blocks of the walls on the floor they stand on, with no lava by it (two tries a rod) | opens the two wall blocks facing the rod, walks over for it and back in, and puts them back; turns back at once if a hit takes it under 12 health or 6 down, or sets it alight. The rods of blazes shot from the walls fall just outside them, and with a crowd about the walls never come down: one test bot, walled in for 9 of its 12 turns with 7 to 12 blazes about, saw 10 die round its walls, 2 to 9 blocks off, and had no rods; another saw 15 die round its walls, most 4 to 7 blocks off, and had none in 25. In the `rod-outside-walls` check (three blazes, a rod 3 blocks off) it went out, picked it up and was back in with full health |
| shut window | a window left open in the walls while the window fight isn't running (another reflex cut it short) | puts the wall block back. A bot whose window fight gave way to the fight reflex stood in its walls with the window open, waiting for calm, and was shot alight through it from 14 health to dead in 30 s |
| mend walls | walled in (see hide) and standing inside, with a wall cell that lets fire in (a fortress fence the walls were built against, a block a ghast blew out) | fills the cell. One bot walled in beside a fence window burned to death inside from 19 health. A cell the agent's own code digs out of the walls is the code's: the walls are left to it, as a player who walls in decides when to dig out. Recording 51's bot, out of food in its walls by a blaze spawner at 11 health, was sent back to its portal to eat, and this reflex stopped the walk at the first block and put it back, 21 times in 10 minutes, a turn every 30 s, until the run was stopped. In the leave-walls-by-code scenario (walled in from three blazes, two of which then go, and code that walks off through the wall away from the third) the code before stopped at the first block (1 of 1); now the walk goes out, 2 of 2. Recording 52's bot was stopped the same way from 47 minutes in, 38 times in 19 minutes (34 of them over one cell) until the run was stopped, though that code did see such digs: nothing heard the end of the dig any more. mineflayer-pathfinder, when it gives up a path in the middle of a dig, calls `removeAllListeners('diggingCompleted', fn)`, which takes no second argument, so every listener of the event goes (mineflayer's digging code does the same at each death). Now the listener is put back at each tick and each spawn, and a wall cell that goes to air while the bot is digging it is also seen from the block update, which no plugin clears (two unit tests, both failing on the code before). And whatever the cause, once mend-box has stopped the code twice in 2 minutes in the same walls, the third time they are left to it: in the mend-stops-code scenario (walled in, then three times the code starts and a wall cell is set to air by a server command, which no dig sees) the code before stopped it all three times; now twice and then not, 3 of 3. With no block left that stays where it is put, gravel or sand goes in a cell that has a block under it to hold it up (a wall cell at head height stands on the one at the feet). Recording 71's bot, walled in on a perch one block wide in the Nether with blazes about, had put its last block in its walls when a cell at head height opened to a blaze; it carried 16 gravel, mended the cell "0 of 1" every 5 s for 70 s, alight the whole time, and burned to death from 19 health. In the wall-in-gravel-gap scenario (walled in from three blazes with 12 netherrack and 16 gravel, the netherrack left then taken away and a head-height wall cell set to air), the code before mended "0 of 1" twice and left the cell open (1 of 1 runs); the new code put gravel in it within a second (2 of 2 runs), and the wall-in-fire-gap scenario still passes |
| kill in the walls | walled or dug in (see hide) with a hostile mob in the shelter with it: in a wall cell or its own, or in the hole's shaft | hits it with the best weapon at full strength each swing until it is dead or out (12 s at most). The fight stands down in a shelter (mobs on the roof can't get in), and a gap can't be mended with a mob in it: a stage bot back in its walls from a dash for a rod had a blaze come into the open gap and was shot from 20 health to dead in 12 s without a swing, the mend putting nothing in three times. In the blaze-in-walls scenario (walled in from three blazes, then the two blocks of one wall taken out and a blaze put in the gap) it killed the blaze in 2.8 and 2.9 s, and in a third run the gap was mended within 7 s of the kill; the code before left the blaze there both times (it was not hit in 12 s). A mob in a corner beside the walls is not in them (the walls are the four sides and the roof): a stage bot at 6 health hit a skeleton standing in one 20 times in 27 s, each one stopping its eating, and its health stayed at 6. In the mob-in-corner scenario (walled in, then a skeleton with no AI put in a corner) the code before hit it until it died; now it is left there, 3 of 3 |
| shut the shaft | standing at the foot of a one-wide shaft (blocks on all four sides at its feet and head), on the ground, not in water or lava, with a creeper within 10 blocks no lower than the cell over its head and within 6 blocks of the shaft's line, not yet in the shaft over that cell, and a block to put | puts a block in the shaft just over its head, before the run and the fight, out of the creeper's sight; while it is shut in so (the four sides and the block over its head), a creeper it cannot see is no fight for it. Side run 18's bot, with no armour, a stone sword and 82 cobblestone, ran 10 blocks from a creeper and 7 zombies in a cave at y 26 and at once dug straight down for iron; 5 blocks down, the fight reflex took on the creeper, 5 blocks off ("creeper 5 blocks away and no way back from it"), and it went off after 3 hits, 20 health to 2. In the creeper-shaft scenario (a closed, lit stone room, the bot at the foot of a shaft 5 deep in its floor with its code running, a creeper dropped into the shaft's mouth 2 blocks over the floor) the code before ran ("creeper nearby"), got nowhere and died in the blast, 3 times in 3; now it put a block over its head each time before the creeper came down, and the creeper stood on the block for the 30 s the scenario waits without going off, and the bot lost no health, 3 of 3 (fixed: since the code of 17 December 13:00; scenario `creeper-shaft`, old 0 of 3, new 3 of 3; not yet in a live run) |
| flee | a creeper or worse close by, health 8 or less (less what withering will still take: a wither skeleton's hit keeps hurting for 10 s; and 4 more while alight in the Nether, where there is no water to put it out), more mobs than it should fight (one without a weapon, three with a sword or axe, four with a shield as well and 14 health or more; a blaze or a wither skeleton counts as two, so a shielded bot takes on two blazes at a spawner), an archer shooting when it has no weapon, a drowned holding a trident out in the water while the bot is on land (the nearest mob, once seen: they miss more than they hit), or a big neutral mob that turned on it (a polar bear or zombified piglin without a weapon; an iron golem always), all slower than a sprint | runs to a spot about 10 blocks directly away from them, re-picking it as they follow, until they are 12 blocks off (an archer that has been shooting, or any blaze or ghast: 22 blocks, or out of its sight; an archer that has not shot yet: 10, or out of its sight, not just out of the 6 that set the flee off; a creeper it ran from in the last 3 minutes, back again: 22 blocks in its sight, or 16 out of it, past the 16 a creeper follows to, since recording 71's bot with no weapon ran from creepers 17 times in 88 s, each run ending with the creeper 12 blocks off and the next starting 1 to 5 s later). Without a weapon, running from archers marks the place to keep away from (20 blocks round) until it has a sword and armour, so its gathering goes elsewhere: a bot that respawned with nothing went back to the trees by one skeleton for 9 minutes, 111 turns each stopped by it. Looks where it runs: not toward another hostile mob it isn't fleeing yet (a wither skeleton round the corner of a fortress). From dry land it never runs into water: with no dry spot well away from them all, it takes one no nearer to any of them (along a shore), and with none of those either it stops rather than go into the water. In the water by a bank (knocked in, say), it first climbs out onto a dry spot within 3 blocks, no more than a block over the water and no nearer to any of them, up to three times a flee, as a player swims for the shore: the pathfinder swims but won't climb out of deep water onto a bank, and a bot knocked into the sea at its edge in the `trident-shore` check (see Testing), with two drowned throwing from it, found no path to the beach a block away, was hit from 20 to 2.5 there and died. In that check the code before failed 3 of 3 (2 died, the third went down to 6); with the flee from tridents, 4 of 5 passed (the fifth was the bot knocked into the sea); with the climb out too, 4 of 5 (the bot that died stood on the beach, see fight). Runs without digging, unless it hasn't moved for 3 s (boxed in, say inside a tree trunk). If it can't move at all and nothing hit it in those 12 s, they can't get at it either: it leaves them be for 30 s so the agent can carry on (unless one hits it, or a creeper comes within 5 blocks). A flee from mobs that only walk up and hit (zombies, husks, spiders and the like; not endermen) with a sword or axe in hand stops in its first 2.5 s once two searches for a way out have found none, and the bot fights where it stands for the next 15 s, as a player with nowhere to run turns on them: recording 85's bot, with 4 zombies on it beside a zombie spawner deep in its mine at 206:16, ran at 12.9 health, was hit down to 8 in 2 s of running, turned to fight and died (scenario `zombie-crowd-kit`, a closed stone room with that kit: old 1 of 4, new 4 of 4; the recording's log does not show whether its searches in the mine found a way; not yet in a live run). Raising the shield against the crowd and keeping to one zombie at a time were tried as well and dropped (1 of 4 and 0 of 3) |
| fight | a hostile mob within 7 blocks in view (3 if hidden), an archer within 6 (a drowned holding a trident is one), or anything that just hit it; while the running code fights with mineflayer-pvp itself, only once something other than what that fight is after has hit the bot in the last 3 s (flee holds back the same way while health is over 6), as a player turns on what is biting them. Side run 16's bot, out for string at night by a river, was shot by a skeleton once and bitten five times in 5 s, from 19 health to 8.9, as its hunt went on, and neither reflex stepped in, most likely standing by for the hunt's own fight; it turned to fight at 8.9, ran at 7 and died 10 s later (fixed: since the code of 17 December 07:01; scenario `string-hunt-bitten`, old 0 of 2, new 3 of 3; not yet in a live run) | best sword or axe and shield (bare hands without one: a pickaxe or shovel swings too slowly to beat a fist), mineflayer-pvp, switches to whatever is hitting it, stops when they are dead or gone, or after 8 s without a hit landing either way or a block gained on it (it can't get at them; 5 s against a skeleton or other archer, whose arrows from out of sword reach count for nothing); the mob it couldn't get at is then left alone for 20 s, unless it comes close or hits, and so is any other walker that stood within 8 blocks of the bot for 4 s or more of the fight without hitting it (it can't get at the bot either); one given up on again within 3 minutes is left alone for 60 s, and the next time for 120 s. In recording 80 two zombies in a cave beside the bot's shaft, out of reach both ways, made 8 fights in 3.5 minutes on one bucket of water: each fight left alone only the one it went for, the other broke into the next turn's code, and the calm wait before each turn waited up to a minute on it (fixed: the walkers by it are left alone too, for longer each time; scenario `penned-pair`, old 0 of 2, new 3 of 3; not yet in a live run). A swing is held where no line from the bot's eyes to the mob is clear of blocks, as a player's crosshair stops at a wall (`src/bot/hitSight.ts`; scenario `wall-hit`, old 0 of 2, new 3 of 3; not yet in a live run). A hit on the bot counts only when the server names the mob being fought as the one that dealt it: in the `fight-stuck-shot` check (a zombie it can't reach up on a post, a skeleton shooting from behind) the skeleton's arrows kept the fight with the zombie going for 20 s in 1 of 2 runs on the code before, and for 18 to 20 s in 2 of 2 when any hit taken close to the target counted; now it gives up on the zombie after 9 s and goes for the skeleton (3 of 3). In the `fight-archer-out-of-reach` check (a skeleton penned on an island in a lava moat, out of sword reach, shooting) it gives the fight up after 5.0 s; the code before stood at the bank for the whole 20.1 s, as side run 2's bot stood 8 s by a skeleton spawner without a swing, from 14.5 health to 6. Swings land as critical hits where there is headroom: it jumps just before the weapon has recharged and strikes on the way down, as players do. Flyers (blazes, ghasts, phantoms) it fights from the ground, shield raised and facing them (see the Nether below). An enderman more than 5 blocks off (one that has teleported) it waits for where it stands, shield raised, and hits when it comes back into reach, rather than run after it: in a dragon bench run the bot, in the pit under the perch as the dragon came down, ran 6 blocks after one that had gone 15 blocks off, out of the pit and into the dragon's head (two hits, 18 to 15), and later 10 blocks after another (fixed; scenario `enderman-away`: old 0 of 2, the bot going 3.9 blocks after the enderman; new 3 of 3, not a block). A drowned with a trident out in the water, the bot on land, it fights the same way from the shore, not wading in after it, and gives the fight up once that one has been out of reach in the water for 2 s (the flee above then walks the bot inland). A drowned throwing tridents counts as an archer for the 5 s stall: with the climb out, a bot stood 18 s on the beach with one 3.8 blocks off, one swing in all, the tridents keeping the fight going from 20 health to 8, and died running from it after. It stood there for a second reason too: mineflayer-pvp chases with a follow goal aimed at the block where the mob stood, aimed again only when the mob moves more than 2 blocks from that block, so a hit that knocks the mob 1 to 2 blocks back, where it then stands throwing, leaves the bot at its goal 3.6 to 3.9 blocks off, past the 3.5 it swings from. A chase goal left behind like that is now aimed afresh at the mob. With the stall alone, 3 of 5 `trident-shore` runs passed, none died, and two went down to 5.2; with the goal aimed afresh as well, 5 of 5 passed, the lowest health 11.7, and the goal was aimed afresh 7 times in 3 of the runs. After a kill it steps over for the string, feathers, arrows, pearls or rods lying within 3 blocks of where a mob died and 8 of itself, while that stays safe: health 12 or more, not on fire, nothing that hits within 10 blocks, no blaze or ghast within 24, and firm ground under the drop, not lava. In the `spider-loot` check (a spider holding 2 string it is sure to drop) it ended with all the string in 5 of 5 runs, walking over for it in 1; the code before left 2 of 4 lying in 1 of its 4 runs. The first versions walked over for none: a mob just killed stays listed through its death animation, so it counted as a threat close by, and had no death spot yet. A rider sits on its mount, and a server never says where a rider is, only which way it faces: the game client puts it on the mount, and mineflayer never did, so a baby zombie riding a chicken (a chicken jockey) stayed, for the bot, where it got on while the chicken carried it about. Recording 88's bot, on the bow and arrows stage at 105:15, went from 20 health to dead in 25 s under a zombie's hits, the nearest mob at each hit a chicken 0.2 to 2 blocks off, and no reflex fought or ran until the last 4 s (eat at 7 health, run at 5). A rider now sits where the game shows it, half its mount's height up, and moves on its own again once it gets down or its mount is gone. In the `chicken-jockey` check the bot fought the zombie from 6 or 7 blocks and killed it in 7 or 8 s, its health never under 18, in 3 of 3 runs; the code before never fought it and died in 2 of 2 (fixed: since the code of 17 December 06:47; scenario `chicken-jockey`, old 0 of 2, new 3 of 3; not yet in a live run) |
| fight a creeper | a lone creeper coming at it, with a sword, iron or better on three armour slots (or a shield in the off hand) and health 16 or more (not a charged one, nor one hissing close by, nor by lava or a drop); with a stone sword or better and no such armour, one that has come back after three runs from it in three minutes, at full health | hits it as it walks into reach (the knock-back puts it out of its 3-block trigger) and walks backwards out of the blast while it hisses (it stands still then, and gives up at 7 blocks); if that fails, runs from creepers for a minute. Recording 41's bot, in no armour with a stone sword, ran from creepers 36 times in 4 minutes 22 s one morning and got nothing done; on Easy a blast a block off takes about 17.5 health, and the duel keeps it further off than that. The new creeper-stalker scenario (a stone sword, no armour, full health) failed on the code before: no fight in 6 runs, and a blast took the bot to 11 health. On the new code its first run fought only after 11 runs (near the arena's lava pit and pool it will not fight) and the creeper was lost, not killed; with the pit and the pool lidded over it passed 3 of 3, the creeper killed with 4 hits after 3 to 5 runs and no health lost, and creeper-flee and creeper-duel still passed. With a shield, where there is no room to back away (a dead-end tunnel) it raises the shield at the creeper while it hisses and lets it go off against it (a shield faced at a blast blocks all of it), and between swings it stands instead of stepping back. Recording 45's bot, in an iron chestplate with a shield and an iron sword, ran from creepers 21 and then 30 blocks, then 24 more from a skeleton and a creeper (health 20 to 12), and the runs took it into the cave where it died. In the creeper-shield scenario (that gear, open ground) the code before ran 3 and 4 times in its 2 runs and fought only in one; now it fought at once 5 times in 5, the creeper killed with 4 hits, no run and no health lost. In creeper-shield-tunnel (the same at the end of a dead-end tunnel 1 wide, 2 high and 9 long, the creeper coming up it) the code before ran 3 to 7 times in each of its 5 runs; now in 5 of 6 it did not run, and the creeper went off against the shield after 1 or 2 hits with no health lost; in the sixth the creeper never came up the tunnel. A mob just killed is not counted as a threat any more while its body lies there for about a second (the bot had once killed the creeper, then run 5 blocks from it). One that stops coming (held up, or it has lost the bot) is walked up to and hit, where the two steps towards it are clear and have ground: one of recording 45's duels stood 15 s with a creeper 6 blocks off and never swung. In the creeper-holds-back scenario (a creeper with no AI 6 blocks off, the same gear as creeper-shield) the code before stood off without a hit 3 times in 3; now it walked up and killed it with 4 hits each time, with no run. Run straight after creeper-shield-tunnel, though, it ran from the creeper instead, 2 times in 2: the minute without creeper duels after one goes off (there, against the shield) carried over into the next scenario. The reflex tests' reset clears it now (and so does a death: the ban is about the last life's creeper), and it walked up and killed it after creeper-shield-tunnel 2 times in 2. Where a wall or a drop is straight behind, it backs off at an angle. With a sword and no way back at all, not even to the side (the end of a mine tunnel, the corner of a pit), it fights a lone creeper from 7 blocks, where the flee would set off, whatever its armour or health, and without a shield it stands and hits it even while it hisses, each knock-back putting the blast further off: recording 45's bot, mining with a stone sword after its death, ran from a creeper 11 times in 2 minutes, a duel ended within 2 s (most likely with no room behind it), and the last run ended in the blast 1.7 blocks off (20 to 7). In creeper-tunnel-bare (a stone sword, nothing else, at the end of the dead-end tunnel) the code before ran: twice in 3 a blast took it down to 9.2, and once it dug its way out of the tunnel and killed the creeper on its fourth approach. Now it fought at once 3 times in 3, with no run, and lost 6 health each time: the first hit lands as the creeper crosses its 3-block trigger, so it is hissing already as it is knocked back, and it goes off about 4 blocks away. Hitting it before that would take more than a player's reach. creeper-stalker passed 3 of 3 on the code before and after (one more run on the new code ran four times and took a blast: by the fourth time the creeper was hissing within 4 blocks, where the duel never starts) |
| leave breath | standing in a cloud of the ender dragon's breath (3 to 4 health a second), mid-jump too (a fight's jumps once kept it from firing); during `fightDragon` and `destroyCrystals`, which step out of the breath themselves, only after 1.2 s in it, and at once where there is nowhere to step (every side a wall or a drop of more than 3 blocks); up the tower `openCage` builds beside a cage, which digs down out of it itself, after 3 s | walks straight out from the middle of the cloud to a few blocks past its edge; on the End's arrival platform, where every way off is a drop of 5 blocks or more, it drops off the west side onto the island toward its middle instead (drops allowed down to its health less 3, 8 at most); with nowhere to step, or when the walk finds no way, it digs straight down out of the cloud, a drop of one block at a time onto the block under, 4 blocks at most (nothing slow to dig), and down through a gap under the block dug when the fall leaves it 4 health (the dragon breaks the blocks of a tower it flies through; a late-chain bot on top of such a tower could not get down out of the breath and died there: see the cage-tower check under Testing) |
| leave fire | feet or head in a fire block (fire on netherrack never goes out, and standing in it burns much faster than being alight; one bot stood in it eating until it died) | punches the fire, which puts it out, or else steps to the nearest spot next to it with no fire. Every cell the body is in counts: on soul sand, 7/8 of a block high, the soul fire on it (which burns harder) was in none of the cells looked at, 0.1 and 1.2 blocks over the feet. Side run 13's bot, on soul sand by a fortress with blazes shooting at it, was walled in by the hide reflex (which outranks this one) where it stood, in soul fire, and burned from 11 health to dead inside its walls in 4 s. Now hide waits for this reflex while the bot, alight, stands in fire, and the walls put out any fire in the bot's own cells before each block goes in and once they are up, as a fireball can land while they go up (fixed: scenario `wall-on-soul-fire`, old 0 of 2, walled in on the soul fire and down to 2.2 and 1.5 health, still in it; new 3 of 3, 0.4 s in it, health never under 18; scenario `wall-on-fire`, the same with plain fire on netherrack, old 0 of 2, walled in on the fire and 3.6 s in it before this reflex put it out; new 3 of 3, 0.1 to 0.4 s) |
| hot floor | on magma or a campfire for over a second while not walking a path (4 s while walking; 0.4 s at 8 health or less) | steps to the nearest floor that doesn't burn, with no lava beside it; eating waits meanwhile (a bot stood on magma eating, from 12 health to 0). Each burn lifts the bot off the block for a tick, so the count only starts over after 1.5 s off it: started over at every lift, it never got to its limit, and a bot burned to death on magma in 4 of 17 runs of the scenario Standing on one while a walk searches for a way (still, with nothing to walk yet), the bot crouches, as a player waits there: magma does not burn a crouching player (`crouchForHeat`). The crouch holds from one walk to the next; while it holds, the pathfinder letting go of every key (each time it starts its search over) leaves it alone; the bot stands up as soon as a key to move is pressed or it is off the block; and this reflex counts no time on the floor while the bot crouches. Recording 71's bot, its walks back to its gear in the Nether each ending at the tip of a spit of land in the lava sea, stood on magma there while the next search ran out of time, and this reflex burned it off three turns running, from 17 health to 5 (a piglin then killed it there). In the `magma-tip` scenario (below), the code before was burned off by the reflex about 1.1 s into the first walk, 2 runs of 2; three earlier versions of the crouch (let go at the end of each walk, when a path was found, or with the pathfinder's keys) were burned off too, 9 runs of 9; pressed again a tick after the pathfinder let go of it, the bot still lost 3 or 4 health over the three walks, 3 runs of 3 (the server hears the crouch let go for that tick); now it loses none and the reflex never moves it, 3 runs of 3 |
| put out fire | burning, out of lava | as above; with no bucket and no water within 10 blocks, it lets the fire burn out and tries again 5 s later |
| eat | food 6 or less, or health 10 or less with food under 20; not with its head under water and air under 15 (recording 26 stopped to eat while drowning, and died 4 s later), nor standing in the dragon's breath (a bench bot at 10 health in the edge of the perched dragon's flame stopped the fight to eat there, before the fight stepped it out, and the leave-breath reflex then walked it out through the flame: 12.7 to 3.3 health in 2 s; fixed: out of the breath first; not yet in a live run), nor up a pillar that a mob on foot has hit it on in the last 3 s since it was built or raised (then raise pillar or hit from pillar goes first: recording 45's bot ate twice up a pillar while a zombie hit it from 8 to dead; the pillar-cave scenario above tests this and the higher pillar together, not each on its own). In a fight it eats only from cover, or in a lull at health 10 or less: nothing within 6 blocks (5 for an archer, 8 for a creeper or an enderman, no ghast or blaze within 24), not in lava or water or alight, and no hit from a mob on foot in the last 2 s; then the fight gives way to it. Recording 70's bot, at 9.6 health with food under 18 (so no healing), went 12 blocks after a skeleton in a cave, met two zombies and died with 3 cooked beef and 5 cooked mutton in its bag. In the `fight-lull-eat` scenario (health 10, food 15, a skeleton 12 blocks off that has shot it) the code before fought first and ate after the kill, 3 of 3 (health 9.2, then 12.2); now it eats first, 7 of 7 (health 9.2, then 17.0 to 17.3 after the kill) | best safe food (rotten flesh and the like only when starving), then puts the tool back in hand. At health 10 or less with food under 18, where health does not come back at all, and nothing better, it eats rotten flesh or raw chicken (a hunger effect at worst), never a spider eye or a pufferfish (poison), as a player does in a pinch: recording 43's bot sat in a hole by a blaze spawner for 9 minutes, burning down from 9 health to 6, with food 17 and 2 rotten flesh in its bag. In the rotten-flesh-to-heal scenario (health 6, food 17, 2 rotten flesh and a spider eye) the code before ate nothing and was still at 6.0 health 20 s later; now it ate both pieces, food 17 to 20 each time, and was at 9.7 health 20 s later, the spider eye kept. In cover (walled in, dug in or up a pillar) it eats them up to 14 health, the 14 its walls wait for: recording 54's bot, walled in by blazes, ate a raw chicken at 7 health, healed to 10.4 as its food fell back to 17, and stood there 5 minutes with 6 more in its bag, twice. In the raw-chicken-in-walls scenario (walled in from three blazes at 10 or 11 health, food 17, 6 raw chicken) it was at 14 in 12 to 18 s, 4 of 4; the code before, 0 of 2: still at 13.0 two minutes after eating one at 10 health, and at 11.0 having eaten none. With a bow and arrows it eats so in its walls up to 16, the health the window fight waits for (see fight from cover): side run 11's bot, walled in by a blaze spawner with 8 raw chicken, sat 6 minutes at 15.9 health and food 17 with 5 blazes round its walls, too hurt to shoot and too well to eat. In the raw-chicken-bow-walls check (the same walls at 15.0 health and food 17, with a bow and 32 arrows) the code before ate nothing and opened no window in 90 s, 2 runs of 2; now it eats one raw chicken and is at 16 and shooting from a window 6 s later, 3 of 3 (raw-chicken-in-walls, with no bow, still passes). A bite that ends sooner than a bite can (1.2 s; one takes 1.6) with nothing eaten gets the food put back in hand and a second bite, and the debug log says what was in hand. In recording 56's blaze walls, 7 of 20 logged meals were such empty bites ("food 17 → 17", then "17 → 20" a second or two later). No food was lost, but the healing waited. Each came just as another job ended with a weapon or blocks in hand (an action, the walls fight, the hide). On a quiet test server, with no such job, eating went down 24 times in 24, the code before and now alike (see the eating check under Testing), so something else changes the hand there. The new log line is there to show what does. No bite either when the hand is empty by then: the meal was picked with the last piece already eaten and the bag not yet caught up, and mineflayer's `consume()` read the empty hand and threw ("Cannot read properties of null"), once in recording 71 and once in a run before it; now the bite is not started and the eat ends as not eaten (a unit test; not tried on a test server). |
| hit from pillar | on a hide pillar with a mob below in reach, or a spider that has climbed up to it | hits it with full-strength swings; it can't hit back (a spider can, but the bot stays up rather than come down into the rest). Up there with mobs about, the bot crouches, as a player does, so a hit's knock-back can't slide it off the edge; and a hit from a mob that can't climb (one jumping at it) is no reason to come down: only a flyer and the like up there ends the shelter. A mob out of reach from the middle of the top but not from its edge it leans out to, crouched, as a player does (four up over a wither skeleton that is the only way to reach it: its head is 2.87 under the crouched eyes from the edge, 3.2 from the middle), and it steps back to the middle afterwards, crouched all the way, even when another reflex cuts it short: a bot whose crouch was let go at the edge walked off its pillar, and another was knocked off it by a fireball. Nor does it fight or run from up there at mobs that can't get up to it (a test bot on top turned to fight a blaze with its bow, walked to a spot to shoot from, and stepped off the top) |
| shoot from pillar | on a hide pillar with a bow or crossbow and arrows, nothing in sword reach (from the middle or the edge), and a wither skeleton (or piglin brute, or vindicator) within 16 blocks, or any mob within 24 that shot at it in the last 6 s (a blaze, a skeleton, a piglin's crossbow) | shoots it, one that is shooting at it first; one at the pillar's foot, hidden behind the pillar's top block, from the edge of the top, crouched, at its head, then back to the middle. Three wither skeletons stood round a test bot's pillar four high for a minute and a half, out of its sword's reach, and it came down to them at full health; it now also stays up while it has them to shoot. Side run 15's bot, up its pillar five high from four piglins with a bow, 46 arrows and a shield, was shot about 15 times in 20 s by crossbows 5 to 7 blocks off, ate twice, and died: only a blaze's shots counted, and each bolt read as a piglin jumping at it, so the pillar was raised twice instead. A hit from more than 4 blocks off is now a shot, never a blow from below, whatever the mob (fixed: shot back at; scenario `pillar-crossbow`, old 0 of 4, new 4 of 4) |
| shield on pillar | on a hide pillar, a shield in the off hand or the bag, and an archer (or a piglin or a drowned, which shoot too) in sight that shot at it in the last 4 s, unless it has a bow and arrows to shoot back with (shoot from pillar): a shield faces one way, and the shots keep coming until the mob is dead | faces the archer with the shield raised, as a player holds it, until hitting a mob below, eating or raising the pillar comes first (they rank above it). A shield in the bag goes to the off hand first, as a player swaps it there: a test bot that went up its pillar from a piglin pack before any fight (the fight puts it there) stood 70 s under a crossbow piglin's bolts with its shield in the bag, 20 health to 2.6 (fixed: since the code of 17 December 13:00; scenario `piglin-hoglin-pack`, with the shield 4 of 4, 15.7 to 17.5 at their lowest; not yet in a live run). It gives way once the bot has healed to 18 or more 30 s after going up with only shooters about and no blaze or ghast within 64 blocks: then it comes down to them (see `hide`). With the shield and nothing more, those 4 test bots stood up there the whole 90 s while the crossbow piglin lived; now they come down 30 to 32 s after going up and kill it within 5 s of stepping down. Nor does the shield cut that get-down short: two test bots, a bolt in them a second into the step off, had it stopped for the shield, and one stood the next 20 s behind it up there. Against one skeleton shooting at a bot on its pillar for 25 s (no food, no healing; the zombies it was built against gone), the bot lived 4 times in 4 with the shield, losing 4.9, 2.5 and 4.5 health from 8 and none from 12, and was shot dead 4 times in 4 without one (three from 8, one from 12). In the horde scenario it went up once or not at all in each of 4 runs, the mobs below keeping the bot swinging, and made no clear difference there (health 30 s after reaching the top: mean 15.6, against 15.3). It faces along the corner of its box on the archer's side, not straight at the archer, unless the archer is right on one of the box's axes: the game takes an arrow on the shield by where it came into the bot's box (within 90 degrees of where the head points), not by where it was shot from, and from off an axis an arrow can come in through the side face behind the box's middle. A test bot on its pillar facing a crossbow piglin 20 degrees off the axis took one bolt in four through its raised shield (fixed: since the code of 17 December 13:00; scenario `shield-angle`, a skeleton 20 degrees off the axis, old 12 arrows through the raised shield of 189 in 8 runs, new 2 of 192, both at the end of a minute, see below; `shield-angle-axis`, right on the axis, 1 of 71 in 3 runs; and a unit test; not yet in a live run). A bow drawn or a crossbow wound at the bot in plain sight within 24 blocks counts as a shot, so the shield is up before the arrow comes: a shield blocks only a quarter of a second after it goes up, and test bots that raised it at the first arrow took that arrow, 12 to 10 health (fixed: since the code of 17 December 13:00; scenario `pillar-archer`, old 8 runs of 12 lost 2.0 to 4.5 health, new 6 of 6 lost none; and a unit test; not yet in a live run). It holds the shield up a minute at a time, not 20 s: at each end it came down and went up again a second later, and a test bot on its pillar took a skeleton's arrow in that second, 10 to 8 health. When the minute ends with the archer still shooting, the shield stays up into the next run, as a player keeps holding it: lowered and raised again, it blocked nothing for that quarter of a second, and arrows came through then (fixed: since the code of 17 December 13:00; scenario `shield-angle`, with the new facing, 2 arrows through in 8 runs, both at the end of a minute; now none in 4 runs, 96 arrows at the bot; a first try let the stop that follows each reflex run lower the shield it meant to keep up: 7 arrows in, in 4 runs, each in the seconds after the end of a minute; not yet in a live run) |
| raise pillar | on a hide pillar, under 14 health, just hit by a mob below that can't climb (a wither skeleton at the top of its jump), or by an enderman | puts one more block under itself, up to five in all. An enderman is 2.9 tall, so with a jump it reaches the top of a pillar three high, and it picks up netherrack and dirt up to 3 blocks over its feet: a bot on such a pillar was hit from 4 health to 2, dropped a block, and died. Five high is past both, so against an enderman the hide reflex now builds five at once where there is headroom: built to three, with the rest added only after a hit up there, a bot that got to the top at 2 health died of that hit in 2 of 4 runs of enderman-pressed; five at once, 6 of 6 lived |
| leave water | head under water while no code is running | swims to dry land. A landing counts only once the bot stands steady on the bank: recording 41 ran this reflex 80 times in under three minutes at one bank, each run counting a tick out of the water on the bank's lip as a landing, and the bot sliding back in. In a pool built like that spot (water two deep, the bank one block over the water, rock two blocks over the bank), the code before ran it 60 times in 90 s and was still in the water at the end; now once, onto the bank, and dry for the 89 s after. Water running down onto its head from above (not a source, fed from nothing beside it) is plugged first: a block goes in the first cell over its head clear of its body, and the water under it runs dry. Side run 11's bot filled its bucket at the top of a one-wide shaft it had dug up to an aquifer, the water came down the shaft onto it, it swam 4 s up into 14 blocks of water under rock (it looked only 8 blocks up for a roof; now 20), swam back down to its last breath at the shaft's foot, flooded by then, and drowned with 161 cobblestone on it (a last breath that has flooded since is no longer gone back to). In the `falling-shaft` scenario, built like that shaft, the code before drowned (1 of 1); now it plugs the shaft and the water runs dry (2 of 2, air never under 19). Water running in over its head from beside it is cut off the same way: where the water at its eyes is a flow (not a source, nor falling) with none over it, fed only from one or two cells beside it that each have something solid by them, a block goes in each, unless water as high stands beside the head too (a river or a wide flow, which a block or two would not stop). Recording 90's bot filled its bucket from a pool beside its branch mine and was left in a pocket one block across, its way out one block high, with the pool running in over its head through a one-wide gap; leave-water and surface ran 14 times in 8 minutes, 30 s each, its air down to 13 and back, until a call for arrows walked it out (fixed: since the code of 17 December 15:10; scenario `side-spill`, see Testing, old 0 of 2, new 3 of 3; not yet in a live run). The head counts as under water by the game's own rule: from a ninth of a block under the eyes, up to how high the water stands in that cell (8/9 of a block for a source or still water, (8 − n)/9 for a flow of level n, the whole block with water over it). Side run 19's bot stood with its eyes in a flow of level 5, over its surface, its air at 20 of 20 for 90 s, while the reflexes counted its head under water and leave-water ran three times (fixed: since the code of 17 December 15:10; unit test; not yet in a live run). Banks it has tried in the last 3 minutes without getting out go after the others: in the `sea-cliff` scenario the bot tried first, each run, a bank beside the overhang that it could not climb onto, and spent the run's 30 s there, four runs running, never trying the two other banks it had found, 5 and 7 blocks off (fixed: since the code of 17 December 15:10; scenario `sea-cliff`, old 0 of 2, back at the same bank each run, new 3 of 3, each run at a bank not yet tried and out on the third, on the bank 7 blocks off; not yet in a live run). The water scenarios `falling-shaft`, `waterfall-step`, `steep-pool`, `flooded-shaft`, `mud-overhang`, `idle-under-water`, `lake-overhang`, `flooded-cave`, `drowning-waterlogged`, `open-sea`, `bank-lip` and `steep-pool-low-air` passed on the code with the gap plug, before the banks tried lately, 1 run of each; on the code of 17 December 15:10 they passed again, 1 run of each, as did `swamp-lip`, `flooded-dive`, `drowning-interrupts`, `pool-drowned` and `sea-cliff-busy`, and `side-spill` 2 more of 2. |
| snack | food 14 or less, or healing, and no code running; not in the dragon's breath | same as eat |
| dig in / dig out | usage-limit pause, or a night waited out (`waitOutNight()`) / pause over, or morning | see Usage limits; covered hole three deep, roofed with dirt or cobblestone |
| put on armour | better armour, or a shield with none in the off hand, in the inventory and no code running | wears it (a shield goes in the off-hand). A shield alone starts it since the code of 17 December 13:00 (before, only better armour did, and a test bot with its shield in the bag went up its pillar without it; scenario `piglin-hoglin-pack`; not yet in a live run) |
| drop junk | two or fewer free slots and no code running | drops what isn't worth carrying (seeds, poisonous potatoes, flowers, stone variants, dirt over 32, cobblestone over 128...) so useful drops still fit, where it won't be picked back up: into lava when some is within a toss; under a roof (a tunnel, a cave) into a hole two deep dug beside the bot and covered over, as a stack two blocks down is out of a player's pickup reach; else thrown along the most open way (behind the bot if that is open), out past the pickup reach. With no lava, no hole and no room to throw it keeps the junk while a slot is free; with none free it drops it on the floor all the same, along the most open way and at least 1.5 blocks out (past the pickup reach). In recording 28 the bot, in a tunnel by a lava lake at y −55 with no spot for a hole, kept its junk with no slot free, and the five obsidian it cast and mined in the next two turns stayed on the ground. A check with a full bag at the end of a dead-end tunnel three long over bedrock (junk-no-hole) failed on the old code (all 2,240 cobblestone kept, no slot free) and passed 3 of 3 after: 2,112 on the floor down the tunnel, 128 kept, none picked back up, 33 slots free; junk-in-tunnel still passed. The skills that mine (ore, obsidian) now make a slot the same way before they dig into a full bag, even when a stack of what drops has room: the collecting library will not dig with no slot empty, and recording 41's bot, its bag full and 2 raw iron in one stack, failed so at four iron ores in 13 s and lost the turn. Wooden and golden tools count as junk once a better one of the kind is in the bag (the stone pickaxe stays, as the spare for plain rock), as do the newer ground covers (leaf litter, wildflowers, dry grass) and the Nether's soul sand and soil. Where the stacks really came to rest is watched, and paths keep off those piles until they despawn (a bot that ran back over 397 dropped cobblestone had it all back). In recording 25 the bot dropped the same 180 cobbled deepslate twice in 9 s and "50 into lava" three times in 34 s: mineflayer sends a new look with the next physics tick, and the toss went out first, along the old look (steeply down at its feet, after digging). It now waits for the look to reach the server; a probe at 30 degrees down landed the stack 2 blocks out after the wait, and none could be found without it. In a 1x1 shaft no side is open to toss through: it cuts an opening into the wall at the feet and the head first, as a player cuts a niche, unless gravel or sand over it would come down into it. Recording 43's bot, at the foot of a shaft dug down to gravel for flint with 63 cobbled deepslate in its bag, failed at 5 gravel in 1 s ("There are no defined chest locations!"). In the junk-in-shaft check (a full bag of cobblestone at the foot of a shaft 8 deep) the code before dropped nothing and had no slot free; now it dropped 2,112 into a covered hole, none picked back up, 33 slots free. A check that fills the bag with cobblestone in a tunnel two high (junk-in-tunnel) failed in the three runs before that fix (29 to 31 of the 32 stacks came to rest on the rim of the hole, and walking the tunnel picked most back up) and passed 3 of 3 after it: all 32 stacks at the bottom of the hole, the hole covered, and 127 or 128 cobblestone still in the bag after walking the tunnel both ways over it. Recording 53's bot dropped the same 14 leaf litter three times in 47 s at the foot of a shaft: the hole was cut one block out from the shaft, and digging on down brought the bot back within the pickup reach of it (the reach goes through rock). In a test of that (a shaft 12 deep at a random spot, the junk into a covered hole, then 6 blocks further down) the code before had all 14 litter back in the bag in 3 of 3 runs. The hole now goes two blocks out from a shaft's wall and only over a solid floor, it is noted as a pile, and stair steps and cave sidesteps take the sides away from it first: in the three runs since where the litter went into the hole, none of it came back (0 in the bag 6 blocks down), and in two more only cobblestone needed to go. Recording 62's bot, in a mine with no slot free at 43:38, failed at an iron ore 1 block off 4 times in a turn ("There are no defined chest locations!") and then stood 25 s twice trying to place diorite: the only junk in its bag was 3 diorite, and each slot that made was filled again by the stone dug on the way to the ore. With no slot free it now also gives up wool beside a bed (a bed is all wool is for here), an egg beside a bow and arrows, rabbit hide and leather (nothing it makes uses them), and a lone stone pickaxe with 10 uses or fewer left beside an iron or diamond one; in a unit test of that bag this is 7 more stacks to drop. Not yet seen in a run. The same recording at 51 min, its bag full at the iron for leggings and boots, failed 8 times in a turn after drops of 1 or 2 cobblestone: mineflayer's toss takes from the first stack it finds, so 1 out of a bag of 64 and 1 came off the 64, and both stacks stayed. The smallest stacks now go first and whole, and with no slot free 48 cobblestone are kept, short of a stack, so that the stone dug on the way to the ore goes onto it and not into the slot freed. The full-bag check (129 cobblestone over three slots, gravel behind two andesite) passed 3 of 3 with that, both gravel got each time; junk-in-tunnel and junk-in-shaft passed, and in junk-no-hole all 33 stacks went 3 blocks down the tunnel and none came back. On a ledge or a perch (open air 4 blocks down or more within 3 blocks of it, no roof) it throws the junk over the edge: recording 62's bot, on a perch over a 19-block drop, threw 18 nether wart blocks along its walkway five times in four minutes and walked back over them each time. In the junk-on-perch scenario (35 stacks of cobblestone on a walkway one block wide 12 blocks up) the 2112 cobblestone went over the edge and none came back as the bot walked the walkway to both ends and back; junk-in-tunnel, junk-in-shaft, junk-no-hole and the full-bag check passed with it (one run each). Wart blocks are no longer junk: they build like netherrack (see the pathfinder's blocks below). Recording 85's bot, back from the Nether on a snowy peak and mining stone for it at 194:54, failed 5 times in a turn at the stone ("There are no defined chest locations!"): its bag held 84 snowballs in 6 slots (each snow layer dug on a walk adds one, and they stack only to 16), and with no slot free nothing in it counted as junk. Snowballs over 64 now go (32 with no slot free, the 32 that stand in for arrows), and snow blocks and mushrooms, which nothing uses; in a unit test of that bag, which fails on the code before, this frees 4 slots, 6 with no slot free. Not yet seen in a run |

Fall damage is checked on every physics tick instead: when a fall is going to hurt and the bot
carries a water bucket, it looks down, pours the water just before landing, and scoops it back up.
No turn starts while the bot is falling. In recording 42 this reflex cut a dig short with the bot
24 blocks up, the next turn began at once, and its code dug and walked in mid-air. The wait before
each turn now holds until it is down: on the test server (calm-after-landing, a 30-block fall with a
bucket) the old code said calm after 0.75 s with the bot still 12.7 blocks up, the new one after 2 s,
on the floor. In the Nether it pours no water: it boils away there. A fall the bot died of is not reported as one it
lived through: a test bot that poured the bucket and died on landing was told it "poured the bucket and lost 0
health" (the report now waits for the landing and says nothing after a death; `test/unit/fall.test.ts`).
While the bucket is coming out, no other reflex starts, one that is running is stopped, and the
bucket goes back into the hand if anything took it. Recording 78's bot, its bag full, fell 25 blocks
down its own mine shaft: the fall stopped its code, which let the drop-junk reflex start, and in a
shaft that digs a hole for the junk with the pickaxe in hand; the bot hit the floor with no water
poured and died (fixed: scenario `fall-full-bag`, a full bag and a fall down a shaft one block wide
and 30 deep; old 0 of 2, both died, new 3 of 3, the water poured and no health lost;
`fall-with-bucket`, `calm-after-landing`, `fall-without-bucket` and `junk-no-hole` passed with it).

```bash
npm run test:reflexes -- --only fall-full-bag,fall-with-bucket,calm-after-landing
```

The reflexes and the LLM's code share a lock (`src/agent/control.ts`). The urgent reflexes (all but
fight from cover, leave water, snack, dig in / dig out, put on armour and drop junk) stop the running action; the rest wait until no code is running (the LLM is thinking,
or the agent is paused). A more urgent reflex preempts a less urgent one, and the reflexes keep the
lock from one to the next (a fight that turns into a flee, then a snack), so no new code starts in
between. Before each turn the agent waits until no reflex is running and no mob is on the bot (up to
30 seconds, or up to two minutes while it hides), so it doesn't spend a model call planning from a
snapshot taken mid-fight. At health 6 or less, or when three actions in the last 90 seconds were cut
short by reflexes (a busy night), it also waits for every hostile mob in sight within 16 blocks to go
(up to two minutes, one when healthy): otherwise the mob comes straight back, the next action is
interrupted within seconds, and the model call is wasted. An action stopped this way shows up in the next prompt as `INTERRUPTED` with the reason, does not count
towards the three-failures rethink (but four stops in a row for air on the same subgoal do bring on a
rethink: recording 57's bot was stopped for air 217 times in 25 minutes, diving from the same spot for
the same iron; unit tests check the count), and the reflex leaves a note such as
`Reflex: Fought a zombie with stone_sword: killed a zombie (lost 2 health, health 18/20)`.
The action a reflex broke into is run again as it was, without a model call, up to twice in a row (a
player who fights off a hoglin goes back to what they were doing), but not with health under 14, food
under 18 and nothing to eat: then it plans afresh, so the plan can be to go back for food. Recording 51's
bot, walled in at 11 health by a blaze spawner with its last food eaten, was put back into its blaze code
that way and spent 48 s "healing" there, 11 health to 11. In the Nether with nothing to eat and food under
18, a turn waits for 30 s after walling in, not two minutes (five under 14 health): health will not come
back there, and recording 51's bot stood in its walls for five minutes at 11 health and 17 food before it
planned. These two rules come from recording 51's
log; neither has been seen in a run yet (the one stage test made for them, job596, ended in a fall unrelated to them).
In walls on a one-wide perch (see hide) at health 16 or more, a turn waits 20 s after walling in, not
two minutes, unless a window fight from them is still going on (then until it ends, two minutes at
most). Such walls stay up while a ghast is within 64 blocks or a blaze within 32, seen or not, for up
to 3 minutes, and what comes after the wait is the agent's code going on from them either way.
Recording 75's bot, at full health on its own stair up to a fortress with a blaze hidden 25 blocks off
and a ghast 45 off, waited 100 s and then 92 s in such walls after its window fight had found nothing
in view; each time its next turn went on at once (fixed: scenario `perch-calm`, the blaze shut in on
its pad 28 blocks off once the walls are up, old the next turn 120 s after the walls in 2 of 2, new 30
s in 3 of 3, the walls still up; not yet in a live run). `perch-calm-fight` leaves the blaze in view:
the window fight shot it dead and the walls came down before the next turn, 25 and 30 s after they
went up, in 2 of 2 (new code only).

```bash
npm run test:reflexes -- --only perch-calm,perch-calm-fight,perch-edge
```

The wait for mobs to go at health 6 or less, or after three actions cut short, is not kept in the
Nether with food under 18 and nothing to eat: health will not come back there, the wait only gives the
mob time to come, and the next code is the way out (back through the portal for food, or a tunnel
through the rock). Recording 88's bot, at 3.7 health with nothing to eat 143 blocks from its portal,
its last walk turned into the rock by two mobs about, stood 64 s in its own tunnel before its next
turn, until a piglin came and killed it (fixed: since the code of 17 December 08:09; scenario
`nether-starving-calm`, a piglin with no AI 12 blocks off in plain sight, the bot at 5 health and 17
food with nothing to eat, old the wait still going after 40 s in 0 of 2, new over after 0.8 s in 3 of
3; `penned-pair` and `nether-no-food-comes-out` pass with it; not yet in a live run).

```bash
npm run test:reflexes -- --only nether-starving-calm,penned-pair,nether-no-food-comes-out
```

Neutral mobs (endermen, zombified piglins, spiders in daylight, wolves...) are left alone unless
they attack, and a mob a fight couldn't reach is ignored for 20 seconds unless it starts hitting.
Piglins count as neutral only while the bot wears a piece of gold armour, as in the game: without
one they go for a player on sight, so they are hostile to the reflexes from the start. Recording
71's bot, its golden helmet lost in an earlier death, was back in the Nether at 5 health, some 27
blocks from its portal, with a piglin about, which the reflexes left alone as neutral; 9 s later
the piglin killed it with a single blow (see the `piglin-low` scenario under hide, above).

A skill whose job is fighting one kind of mob says so while it runs (`claim(bot, 'mob:blaze')` in
`killBlazes`, `mob:enderman` in `huntEndermen`): the fight reflex then leaves those mobs to it. More
of them than it should take on, low health, a volley of blazes (dig in) or any other mob still bring
the flee and hide reflexes in. The skill's own walks stop as soon as one comes in range, so it turns
to fight instead of walking on being shot at. Before this, the fight reflex stopped the blaze skill
whenever a blaze came within 7 blocks of the spawner: 20 of 25 turns in one test ended that way, each
followed by a new turn starting the skill over. With it, two bots killed four blazes each in their
first minutes at the spawner. (A first version kept the flee reflex off too: three endermen a bot had
stared at, which didn't come at once, then arrived together and killed it.)

A wither skeleton within 6 blocks is fought, not run from, while the bot has a sword and more than 6
health (and at most one other mob is on it), even with withering counted against its health: one
keeps up with a running bot and every hit withers it again. Two bots that ran lost 9 health each
over 40 blocks and died. A bot already running (from blazes, say) turns to fight one that catches up
within 3 blocks: a third bot kept running while two of them hit it from behind, and died. When the
blaze skill backs off to heal it now moves away from every blaze in range, not just the nearest: a
bot at 6 health, just back from running, walked 13 blocks back into their fire on its next turn and
burned to death. Blazes and ghasts don't count towards the distance a covered hole needs
from the nearest mob before the bot digs in: they shoot rather than drop in after it, and the hole is
what breaks their line of sight. One bot, boxed in among seven blazes, never dug in because one
hovered 3 blocks off.

Three wither skeletons at once can't be fought on the ground either. Recording 49's bot, at full
health in iron armour with a sword, a shield and a bow, met two in a Nether fortress and then a
third: it fought, ran ("still cornered" at 13 health), turned to fight and ran again, and they
killed it in 12 s, its four swings spread over two of them. A blaze in the air near by had kept it
from building up. A scenario like it (a walled yard of nether bricks open to the sky, the bot in
iron armour and a gold helmet with a sword, a shield, a bow, 25 arrows and 60 blocks, two wither
skeletons walking up from 5 and 7 blocks and a third a few seconds later; then the same with a blaze
held in the air over the yard, and with a live one) killed the code before in 3 runs of 6, and it
cleared the yard once. Now three wither skeletons send the bot up a pillar at any health, and two do
with a blaze about (up to two blazes, and no ghast: up there the shield takes the fireballs); among
several in reach it keeps hitting the one it has hit most rather than the nearest; the pillar goes
four blocks over a wither skeleton's ground, not three, as its jump reaches the feet of a bot
three up (it did in 10 test runs of 16, mostly within a second or two of the bot getting there);
from four up it leans over the edge, crouched, to hit them; with a bow it shoots from up there at
those it can't reach; and it neither fights nor runs from up there at mobs that can't get up to
it. The new code cleared the yard and lived in 9 runs of 9, and so did the code just before that
last rule. Two wither skeletons round a bot at 11 health in a hole one deep (iron armour, sword,
shield, 16 netherrack, food 17) beat the code before in 3 runs of 8: it died in one, and in two
it ended at 2 health on a pillar it had raised to five blocks, out of reach of what was left of
them. Now it killed both and lived in 12 runs of 12 (the first 8 before that last rule).

Running from a creeper while a zombie keeps up is the same trap. Recording 48's bot ran from a
creeper 4 to 6 blocks off for 11 s, at night, with a zombie 2 blocks behind it the whole way, and went
from 20 health to dead without a swing; the flee kept ending "still cornered by zombie" and starting
again. Now, once a run has ended cornered in the last 10 s, with a sword or axe, a zombie (or other
mob on foot) within 3 blocks and the creeper more than 3 blocks off, the bot turns on the zombie; a
creeper within 3 blocks still means run. A unit test checks the choice: the code before fled in that
spot (`expected 'fight', got 'flee'`), the new code fights the zombie, and both still flee when the
creeper is 2.8 blocks off or the zombie 5 blocks off. The reflex scenario `creeper-zombie` (a bedrock
pen 9 by 9 with a creeper that has no AI, a baby zombie and the bot with a stone sword) did not show
the difference: both codes killed the zombie, at 14.6 to 17.3 lowest health, 2 runs each (the code
before fought once its run ended cornered). It stays as a check that the pair is survived.

Deaths are read from the server's death message. Each one is saved in `data/progress.json` (time,
turn, cause, position, items lost), and the next prompt says what happened:
`You died: was slain by Zombie, at (112, 64, -30). Lost: 3 cobblestone, 1 wooden_pickaxe. ...`

A second death while the first one's things still lie on the ground no longer moves the death spot
when the bot had nothing worth fetching on it the second time (only junk, or starter things: wooden
tools, planks, logs, a crafting table, torches, dirt). Recording 48's bot died at night with its iron
pickaxe, stone pickaxe and iron chestplate, then again 2½ minutes later at 1 health with nothing on
it; `recoverItems()` walked to the second, empty spot while the first one's items despawned. The note
after such a death now says where the earlier items lie and how long they have left. A unit test
drives four deaths on a stand-in bot (iron gear; nothing; a wooden pickaxe, planks and dirt; a stone
sword and food): the spot stays at the first for the second and third and moves for the fourth. The
code before moved it to the empty second spot (fail); the new code passes.

At 8 health or less at night in the Overworld, the scripted plan now calls `hideAndHeal(14)`
before anything that walks, going back for dropped items included: two hits from a zombie or one
creeper's blast kill at 8. The agent then rests between turns as for `waitOutNight()`, the dig-in
reflex makes the covered hole, and the rest ends once health is back to 14. With nothing to eat,
it ends once health has stopped coming back for 20 s with food under 18 (health only regenerates
from food 18 up). A unit test checks the choice: with dropped items 68 blocks off and 7 health at
night, the code before went for them (`recoverItems()`) and the new code hides. On the test
servers, at midnight on random ground at 6 health with 4 cooked beef, the bot healed to 14 or more
within 10 s, eating, in 4 runs of 4: once inside the hole, three times before the hole was dug (the
rest then ends at once). With no food at all, health only came back from 6 to 8 (food fell to 17).
A first version waited for 14 regardless, and two runs stood in their holes at 8 health for 3
minutes until stopped by hand; now the rest ends after half a minute, "health stopped coming back
at 8 (food 17/20, nothing left to eat)" (4 runs of 4), and the next turn chose `waitOutNight()` as
before (three dug in again; one, beside the hole it had just climbed out of, could not). This rule is general play, not a fix for recording 48's second death: that came at
dawn, with food 17 and nothing to eat, when resting could not have healed it.
With no way to heal (food under 18 and nothing to eat), at 8 health or less at night in the
Overworld the plan now waits for morning in a hole (`waitOutNight()`) before going anywhere among the
monsters, going up for food included. Recording 76's bot came back from the Nether at 1 health with
food 13 and nothing to eat at night (75:14), climbed from its portal at y 23 to the surface for food,
and a spider killed it there 33 s after it came out (76:59), its diamond pickaxe, bow, arrows and
iron armour dropped 356 blocks from its spawn (fixed; unit test; not yet in a live run).

### Base skills

`mineBlock(name, count)`, `craftItem(name, count)`, `smeltItem(input, fuel, count)`,
`goTo(x, y, z)`, `goToBlock(name)`, `placeBlock(name, pos)`, `equipBest(category)`, `eat()`,
`attack(entityName)`, `explore(direction, distance)`, plus `countItem(name)`, `findBlocks(name)` and
`inSight(name, maxDistance)`. `findBlocks` finds blocks through rock, as the game's block search
does; `inSight` gives only the nearest block of a type that a player standing there would see: a
face open to the air (or lava, or fire) turned toward the bot's eyes, and nothing solid between the
eyes and the middle of that face (leaves and glass are seen through), within 96 blocks at most.
`mineBlock` takes ore (any `_ore` block and ancient debris) in the same way, as a player mines what
they see: ore in sight, or touching ore it has just dug (the player looks into the hole), within 48
blocks. Down a mine with none in sight it branch-mines, as a player does: a tunnel 16 blocks on the
way it faces, stopping as soon as ore shows in the walls, then a quarter turn where a leg gets nowhere,
up to four legs; with none still, it says so ("No iron_ore in sight within 48 blocks (branch-mined 32
blocks at y 11 and none showed)"). Until the code of 17 December 01:40 it took the nearest ore
`findBlocks` found, through the rock, and dug straight to ore no player could have seen. Checked by
unit tests (`oreSight`: ore in a tunnel's wall and roof seen, ore inside the rock not; ore in a cave
past 7 blocks of rock not seen until the tunnel breaks in). The sight line first went to a point just
inside the open face; ore in the wall beside a tunnel, seen at a slant, then hid behind the stone
next to it, and the first of those tests failed with it (fixed: the line goes to the middle of the
face, as it now does for the fortress too; unit test `oreSight`, old 2 of 3, new 3 of 3). Checked
against the server too (`branch-mine`, below): with none in sight it tunnelled 9 blocks the way it
faced, stopped when an iron ore showed in the wall and mined it, in 17 and 18 s, leaving one shut in
the stone 2 blocks from that wall; with none there it branch-mined 32 blocks in 51 s and said so.
The line goes from where the bot stands: ore right under the rim of a pit or hole beside it is not
seen, as the line passes through the corner of the block under its feet (`deep-ore` and
`ore-beside` failed so, 1 run of 1 and 3 of 3, until their ore was moved further out).
The turn's snapshot does the same for ore, spawners and end portal frames, in its block counts
within 16 and its nearest notable blocks, and so does `explore`'s "Notable nearby": only those in
plain sight. Side run 16's snapshots listed coal_ore 2 to 13 m off inside the hillsides, turn after
turn, while `mineBlock` saw none; a model reading them would dig to ore through rock (fixed: since
the code of 17 December 04:47; unit test `oreSight`, which fails on the code before; not yet in a
live run). With no coal in sight, the scripted plan's `makeTorches` makes charcoal, a log in a
furnace for each coal it lacks (cutting a tree first when it carries too few logs), as a player
does; with no tree in reach either, it fails on the coal as before. Side run 16's bot, on a hillside
with no coal showing, went between `makeTorches` ("No coal in sight within 48 blocks") and an
explore 22 times in 6 minutes: 44 LLM calls for its torches (fixed: since the code of 17 December
04:47; the torches stage on that hillside with its kit, see Testing, old 0 of 2, 8 turns each with
no torches, new 3 of 3, in 1 LLM call each; unit test `torches`; not yet in a live run).
Nothing to burn under rock goes the same way. With raw iron to smelt and no fuel but the 2 planks
kept for sticks, the scripted plan's `getIronIngots`, and its "get fuel" turn after a "No fuel"
failure, mine coal first while the bot has rock over its head, and `mineBlock` branch-mines for it
when none shows, as a player down a mine mines coal rather than climb out to the trees; at the
surface, wood first as before. `underRock()` tells the sandbox's code so: rock over the bot's head
(down a mine, in a tunnel through a hill), no trees or sky in sight from there. Recording 88's bot,
down a mine at y 24 with only those 2 planks, climbed out into a hill and from under its rock (y 64
to 80) went for logs it could not reach ("No way to the log from under the rock" twice, then "No log
within 48 blocks that the bot could reach"): 9 turns for its fuel, until a climb to y 114 got it 3
logs and 2 coal (fixed: since the code of 17 December 05:06; scenario: a pocket two high inside a
block of stone in the sky, coal ore 9 and 12 blocks out in the walls of the tunnels to be and none in
sight, 3 raw iron, 2 planks, a furnace and stone tools, see Testing; old 0 of 2, 6 turns each without
the iron pickaxe: no log within 48 blocks, an explore up out of the stone, a stone axe made of the 2
planks, "No fuel" again; new 3 of 3, in 2 LLM calls each, the coal from branches 9 and 2 blocks
long, and 1 of 1 the same way from the command under Testing; unit test `fuel`, which fails on the
code before; not yet in a live run).
Iron goes the same way, down where it is common rather than up and away. The scripted plan's
`getIronIngots`, with iron still to mine and none in sight, rock over the bot's head and the bot
above y 40 in the Overworld, first digs down to y 16, as the plan did before only after a miss.
And when the iron stages (the iron pickaxe, the armour, the water bucket) find the bot under rock
between y −40 and y 24 after a call that saw no iron or ran out of time, they call the skill again,
and `mineBlock` branch-mines there, instead of `explore`, which climbs out of the rock; after three
calls in a row that branch-mined with none showing, they explore as before. Recording 89's bot, at
y 8 with iron mined there in the three calls before, ran out of time smelting it and was sent to
explore, climbing to y 35. Back down at its furnace it made its chestplate and shield, and failed
on "No iron in sight within 48 blocks" for its sword; after a night's sleep it was sent to explore
again, for its bucket, climbed to y 64 inside a hill, and branch-mined there for its sword and a new
iron pickaxe for three calls with none showing. The stone pickaxe it climbed with and then its iron
one wore out on the way, the stone one made after them wore out at y 16 as iron
came in sight, and with no wood left for sticks it went on climbing out by hand, 6 blocks a call
(fixed: since the code of 17 December 08:23; scenario `iron-deep`, see Testing, old 0 of 2, each
branch-mined at y 50 with none showing, new 3 of 3, down to y 17 with 2 iron mined there in the one
call; unit test `recording 89`, which fails on the code before; in side run 19, at y 16 at the foot of a shaft it had dug, its iron skill failed "No iron in sight within 48 blocks" twice, the plan called it again each time, and it branch-mined on there and had its armour and shield 5 minutes after the first failure, with no climb).
The foot of a shaft dug straight down counts as under rock as well. Both checks, the "under rock"
on the prompt's Position line and the skills' `underRock()`, looked only at the bot's own column,
which a shaft one block wide leaves open to the sky; now, with nothing solid straight up, rock over
three or four of the columns beside the bot (6 or more solid blocks) counts too. A hole two deep, a
roof or an overhang is judged as before. Recording 89's bot, sent to explore, which left it at y 102, dug
straight down from there to y 16 in two calls; at y 39 and again at y 16 its iron skills failed "No
iron in sight within 48 blocks" within a second, with no branch mine, and from y 16 the plan sent it
to explore once more and it climbed back up to y 64 (fixed: since the code of 17 December 08:39;
scenario `iron-deep --shaft`, see Testing, old 0 of 2, each failing in a second at the foot of the
shaft, new 3 of 3, each branch-mining south from there to the ore 6 blocks off; unit test `foot of a
shaft`, which fails on the code before; in side run 19, at the foot of the 53-block shaft it dug from y 69, its position read "under rock" and its iron calls went on there).
A bed with no room to put it down is not iron out of range, and iron in the bag is smelted, not
looked for. The plan read any failure saying "No … within" as nothing in range, so side run 17's
"Could not place the bed (no spot within 12 blocks with room for a bed …)" sent it to explore for
iron, twice, though it carried 6 raw iron and had 2 more in its furnace: the second call took it 45
blocks north, up to y 91, and it then had to walk back to the furnace to smelt them. Now a bed failure is not read so, and with the iron
for the milestone carried (3 for the iron pickaxe, 8 for the chestplate), raw or smelted, the plan
neither explores nor digs down for more (fixed: since the code of 17 December 09:05; unit test `a
bed with no room`, which fails on the code before; not yet in a live run).
Deep in the deepslate, under y -24, the iron skills climb toward y 16 before branch-mining when no
iron shows, as they dig down to it from high in the rock: the game puts only its small iron veins
down there. Recording 89's bot, at y -50 after its diamonds, branch-mined 96 blocks there in three
calls for a bucket's iron with none showing; a rethink then climbed it to y 9, where the branch
mine reached iron 77 blocks on (fixed: since the code of 17 December 09:22; scenario `iron-deep
--low`, see Testing, old 0 of 2, new 3 of 3; unit test `deep in the deepslate`, which fails on the
code before; not yet in a live run; `iron-deep` and `iron-deep --shaft` each passed on the new code,
1 run of each).
Water over the bot's own head does not make the ore beside it a dive. Ore with 4 blocks of water or
more straight over it counts as too deep to dive for and is left, and all the water over it counted,
so ore level with a bot deep under a lake was left too. Recording 90's bot, at y 18 under a lake
whose water began 16 to 21 blocks over its head, left so the iron ore it could see, and with that
ore in sight its branch mine stopped where it stood ("Tunnelled 0 blocks east … (stopped:
iron_ore/deepslate_iron_ore in sight)"): six calls failed within 1 to 4 s each, "No iron in sight
within 48 blocks that the bot could reach (1 more deep under water, too far down to dive for)", and
two climbs toward the surface ran into the lake and took it back down, 14 LLM calls in 3 minutes,
until it dug down again 18 blocks east and its branch mine from there came to other iron. Now water from 2
blocks over the bot's feet up does not count, and the branch mine does not stop for ore it has left
(fixed: since the code of 17 December 15:10; scenario `iron-deep --sunk`, see Testing, old 0 of 2,
each failing so within 5 s, new 3 of 3, with 4 to 6 iron mined in the one call; `iron-deep`,
`iron-deep --shaft` and `iron-deep --low` each passed on it, 1 run of each; not yet in a live run).
Names accept families such as `"log"` or `"planks"`. `explore('random')` is not a coin toss: the bot
keeps a trail of where it has been, and heads the way whose end point is furthest from it, keeping
its heading unless that got stuck, so a hunt for animals covers new ground instead of walking back
and forth over the same hills. Out at sea (water every way) it heads for the least water within 128
blocks and leaves the trail out: weighed against new ground, the shore the bot swam out from always
lost, and one bot swam on out for 380 blocks. In the water it swims there at the surface, as a
player does without a boat, until it meets land (cutting a step into a bank too high to get out
over), and so it does wherever a walk from the water is turned down for going a long way under it:
the walk's way goes along the bottom. The re-gear check's bot, set down in the sea off the spawn
with string for a bow and nowhere to put a crafting table, explored "moved 0 blocks" twice, the way
11 blocks under water with no air (fixed: sea-explore old 0 of 2, new 3 of 3). From the reflexes' hole or walls with four or more
blazes and wither skeletons within 20 blocks (any, at 10 health or less), `explore` goes off through the rock first, as
`killBlazes` does (see `slipAway`), and stops there; with no rock to tunnel into, it stays in. Side
run 2's bot, dug in at full health by a spawner, was sent to explore by a rethink, climbed out of its
hole among as many as 13 blazes, burned, ran into lava and died. The rethink came after three
`killBlazes` turns that each failed at once: the code called a helper before declaring a constant the
helper used (fixed; a unit test now looks through the source for that pattern). In the
`slip-away-explore` scenario (dug in from 5 blazes in netherrack) the bot tunnelled 24 blocks off
with the way in closed behind it; the code before climbed out of the hole among the blazes, and the
reflexes dug it in again.

Under rock `explore` climbs before it walks: in the Overworld under y 56 with little sky light where
the bot stands, and deep in rock at any height (sky light under 8 at its head and 8 or more solid
blocks, trees left out, in the 30 over it, as in a cave under a mountain), it climbs (`climbUp`) on
toward the open sky, not just to y 64, and once it has climbed 2 blocks or more with rock still over
it, the call ends there ("Still under the rock: call explore again to go on up") with no walk in the
time left. Recording 83's bot, out of its portal at y −54 with no pickaxe and no wood, climbed 4 to 12
blocks a call by hand from y 46 and walked on in the rest of each call, mostly back down through the
caves, by up to 13 blocks; once a walk alone took it from y 61 to y 32; and from 103:39, in a cave at
y 58 some 40 blocks under the trees, where the climb no longer began, its walks moved 0 or 1 blocks,
11 calls in 14 minutes, until it was stopped. Its pillar steps took the netherrack and dirt it
carried and never its 27 gravel; now a pillar step takes gravel or sand when nothing else to build
with is left (fixed: scenario `deep-climb` on that bot's own ground, old 0 of 4, new 3 of 3).

A snow layer has no collision shape, so no ray stops on it: the walk to a spot it could be seen from
never ended, and `mineBlock('snow')` dug none. Side run 2's bot, in snow country with no chickens
about, went for 67 snow layers over 12 bow turns (14 minutes) and dug none, then set the bow aside.
Now it walks up beside the layer and digs it, and leaves snow on the trees' crowns alone. In the snow
check (`npm run test:snow`: snow layers on a grass floor, three more on a leaf crown nearer the bot,
a stone shovel) it dug 8 of 8 for 8 snowballs, in 7.6 s and 7.4 s, and left the snow on the leaves;
the code before dug none.

`mineBlock` digs with mineflayer-collectblock, whose `collect()` first waits for the collect before it
to end. One that is waiting to pick up a drop does not end when the walk is stopped: it waits for the
item to go, which, for one it cannot pick up, is the five minutes until it despawns, and every collect
until then waits behind it, standing. Recording 71's bot, after a walk to iron ore ran out of time,
failed every block it went for that way, coal and six birch logs within reach, for five minutes, each
"took longer than 20s (pathfinder: no plan yet; standing, had not moved)". Now a collect left over is
dropped before the next one and when one is given up on. In the stale-collect check (`npm run
test:stale-collect`: a collect left waiting on an iron ingot that can never be picked up, then
`mineBlock('log', 1)` for a log 3 blocks off) the code before got no log in 37 s, 2 runs of 2, with
4 waiters on the old collect left behind; now it has the log in 2.9 to 3.1 s, 3 of 3.

A walk that runs out of time also says which block changes made the pathfinder start over, the two
most frequent with their cells ("block updated 38: dirt→air at (x, y, z) ×30, …"): side run 13's bot
stood 26 s twice on coal 5 blocks under it, its walk started over 38 and 40 times on block updates
with a dirt dig never finished, and the log could not say what was changing. This only adds to the
message; nothing the bot does is changed.

With the cells named, a copy of side run 13's ground showed the loop: the bot dug the dirt under its
feet to get beside the coal, the walk started over on its own dig, and the new plan, made while the
bot dropped into the hole, could not end in that cell (a walk does not end in a cell the bot is only
passing through in the air, the bridge-up rule), so it jumped, put a block back in the hole to stand
on, and the next plan dug it out again: "dirt→air at (4099849, 63, 4700116) ×19, air→dirt ×19". Now a
walk can end in a cell the bot is falling into when there is a block under it to land on; one on the
way up still cannot (fixed: a walk ends in the cell the bot drops into onto a block; scenario
`ore-beside`, old 4 of 9, new 9 of 9). On fresh copies of side run 13's ground the code before ran
out its first walk in 4 runs of 4, put back and dug again 19 to 22 times each: 2 runs got no coal and
2 got it at 32 and 43 s on the next walk; the new code dug that dirt once and had the coal in 5 and
6 s, 2 runs of 2, then 9 more from the vein. Recording 85's log, from before the cells were named,
has walks of the same shape, started over 36 to 46 times with 1 block got from the start: seven at a
deepslate gold ore, ending 58:55 to 61:45 (three calls given up), digging cobbled deepslate or placing
a block. It may have been the same loop; its log does not show it.

The skills try to fail usefully rather than hang. They stop a few seconds before the 60-second limit
and say how far they got. `mineBlock` counts what actually reaches the inventory, prefers blocks
that are easy to reach (not up in a tree canopy, not under water), skips blocks next to lava and
blocks four or more blocks under water (a shipwreck's logs), which the bot can't reach on one breath,
and gives up on a block when its air runs low on the way (the top of a wreck, open only under
water): it surfaces and doesn't try that block again in the session. Ore 10 or more blocks below
the bot it digs down to first, as a player would (straight down, or in a staircase where lava or a
cave is under it), and then goes over to: one pathfinder route that digs 28 blocks down and across
takes longer than the 30 s each block gets (run 14 failed on iron that way for four turns). With
none within 48 blocks, it looks as far as the world is loaded (128 blocks) for one out in the open,
with only air, leaves or logs over it, as a player sees trees on the skyline, and walks over before
giving up: a bot that started 32 blocks from a forest had looked only 48 blocks round and explored
the other way, out to sea. A block within 16 blocks that a walk can't get to in 30 s (a route the
pathfinder gives up on) it mines a way to once, straight at it, tunnel steps across and stair steps
down, as a player digs to an ore in sight (`digTowards`; iron in a cave's floor 8 east and 3 down,
past solid stone: in reach in 11 s, 1 run; until the code of 17 December 01:40 the check sealed the
iron in the stone, in reach in 16 s). One still out of reach, with the rest of its vein, is left be for 5
minutes, across calls: run 18 spent two turns running on the same two iron ores, 30 s each. With
the count in, it takes the rest of an ore vein it is at, as a player does: ore touching a block it
mined in that call and within 5 blocks, up to 8 more, while the bag has room and over 20 s of the
call are left. Recording 40 mined the one iron ore it still lacked for the chestplate, left two more
touching it, and came back for those 3 minutes later, for the bucket.
`craftItem` finds or places a crafting table when the recipe needs one (a table it can't get within
reach of, such as one left up a tree, is skipped and a new one placed; one in the bag is put down
rather than walking back to one left more than 8 blocks off; when the action's time runs out on the
way it says so and keeps the table, as recording 58's bot, 3 steps from its table with about a second
left, was told the table was out of reach and there were no planks; not yet seen in a run), and makes missing planks and sticks
from logs on the way. With under 12 planks' worth of wood left it takes a table it put down along
again, as players carry theirs: run 18 left its table with one log, made sticks from the log down a
mine, and had 2 planks for the table its next pickaxe needed. Below y 50 or in the Nether it takes
it along whatever wood it has: recording 42 put its table down by the lava to make a bucket, left it
there with wood to spare, and 23 minutes later had no table and no planks for one, so its shovel,
leggings and bow all waited on a climb for logs. It picks the table up whenever the dig fits in the
time left, plus a second to pick up the item: a table takes 3.75 s to dig by hand and under 1 s with an
axe. It used to need a flat 8 s. Recording 57 crafted its iron pickaxe 5 s before the deadline and left
its table. Then, 30 blocks down for the chestplate, it had no table and no wood, and climbed out for
logs. That is also why the scripted provider now makes a stone axe early (`craftStoneAxe`), as a player
does. It does this from the furnace milestone to the water bucket, at y 50 or higher, with 3
cobblestone and wood for its sticks to spare, a table or the planks for one, and no failure just
before. With the axe, logs come off in about a quarter of the time and a table in under a second. The
unit tests check when the rule fires; on a test server, two runs from the furnace to the bed each made
the axe (in 3.9 s and 3.4 s) and reached the bed, 9 milestones of 9 in 10 turns, with no death. `smeltItem` places a furnace from the inventory when none is within 32 blocks,
and once the smelt is done and the furnace empty it picks a furnace it put down back up (with a pickaxe;
without one a furnace drops nothing), as a player carries one on, so the next meal or ingot far away
doesn't need 8 more cobblestone. It burns coal first, then wood (but never its only crafting table:
recording 40 burned it on one raw iron 40 blocks down, with no wood to make another), and never its last two planks' worth
of wood (planks, logs or sticks), kept for the sticks of the next tool: recording 62 burnt its last planks on iron 25 blocks
down, its iron pickaxe wore out there 5 minutes later, and it spent 3 minutes going for a log; with neither, a wooden tool that a
better one has replaced, and a lava bucket once the 10 obsidian for the portal are cast (long run 6,
60 blocks down with raw iron and a lava bucket, asked for logs for 9 minutes). With nothing to burn
at all, an empty bucket and lava within 24 blocks, it fills the bucket with lava and burns that (100
items' worth), taking the bucket back out of the fuel slot: recording 40, by its portal at y -59 with
gold to smelt and a bucket in its bag, climbed 50 blocks for wood, twice. Collecting what it left
cooking (`smeltItem(input, 'auto', 0)`) puts fuel in again when the fire has gone out with items still
in it. The furnace's fuel bar can reach mineflayer before it listens for it, and a cold furnace sends
no more, so a cold one read as burning: recording 34 waited by one each turn for 22 minutes, coal in
its bag. The furnace block's lit state settles it now, and with nothing to burn the items come back
out, to go in again once there is fuel. In 2 of 3 runs of the crafting check, collecting after the
time limit (1 of 4 raw iron smelted, 1 coal put in) took a furnace that should still have been
burning for a cold one and took the raw iron back out. It now counts as burning if either the
window's fuel reading or the block says so, and as cold only when it looks cold twice, a second
apart. The check passed 3 of 3 since, but the misreading did not come up in those runs, so whether
this was its cause is not settled. A big batch goes into two or three furnaces at once, as players
smelt one: two for 5 items or more, three for 9 or more, each with its own share of coal or planks,
from furnaces in the bag or made at a table from 8 stone each (keeping 16 for climbing and
bridging). The furnaces it puts down are lit first, with the bigger shares, and the one already
there gets what is left; it picks the new ones up again once they are empty, keeping 4.5 s of the
action for each still to collect, and a call cut short leaves the rest for `smeltItem(input,
'auto', 0)` to collect from all of them. Recording 59 waited by one furnace for the 11 iron ingots of
its leggings and boots from 29:32 to 34:43, the fuel running out once. In the crafting check (11 raw
iron, 5 coal, a furnace and 40 cobblestone by a table, one 60 s action) it smelted 11 in 3 furnaces
and had the 3 furnaces back in its bag in 3 runs of 3; a first try, whose new furnaces the server
refused (the bag still showed the one just put down), got the 5 that one furnace smelts in that
time, and before the share order and the time kept for each furnace, 1 run of 3 had all three back
before the time ran out. Cut short at 34 s, the next call collected the rest from all three, 3
runs of 3. `craftItem` takes planks of mixed kinds where the game does
(the shield, the table, sticks, tools, chests, beds): minecraft-data lists one recipe per kind of plank,
so 4 oak and 2 acacia planks made no shield in recording 34. `placeBlock` without a position picks a free spot next to the bot on
solid ground; up a tree it uses leaves if there's nothing else, or climbs down to ground first. When ingredients are missing, the error lists every item the recipe
accepts ("3 more cobbled_deepslate or blackstone or cobblestone"). `attack` fights as the fight
reflex does: on a ledge or beside lava it steps onto firm ground first and holds it, letting the mob
come rather than following it to the edge. A mob that doesn't come (one down below the ledge) it goes
to: it walks to firm ground beside it. A bot on a ledge over an enderman four blocks down stood still
through every open fight of three turns, with such a spot found each time; the goal was set afresh
every 2.5 s, which starts the pathfinder's search over, so it now keeps the goal while the
pathfinder works out the way. Not yet seen in a test: in the next run the nook (see
`huntEndermen`) took every fight.

Digging times: minecraft-data's 26.1 tables mark 108 blocks (every ore, obsidian, ancient debris,
the metal blocks) as harvestable only by tools better than wood instead of as pickaxe blocks, so
mineflayer ignored the pickaxe's speed on them: obsidian took 75 s with a diamond pickaxe instead of
9.4, iron ore 4.5 s with a stone one instead of 1.1. The bot patches those entries to pickaxe blocks
when it connects (`fixToolData` in `src/bot/createBot.ts`).

Knock-back: since 1.21.9 the server sends an entity's speed, in its spawn and motion packets,
already in blocks a tick, and mineflayer 4.39 still divides it by 8000 as it did the old
whole-number speeds. So every speed the bot read on 26.1 was 8000 times too small, its own too: a
zombie's hit sent it 0.22 blocks a tick sideways and 0.28 up, and it was carried 0.00 blocks, where
a player is knocked about a block back. A bot that is never knocked back fights at an edge as no
player can. Arrows and fireballs read as standing still as well, so each one that spawned within 24
blocks counted as aimed at the bot. The bot now sets entity speeds from those packets at the scale
the game sends, after mineflayer's own handlers so that theirs do not set them again
(`fixPackedSpeeds` in `src/bot/velocity.ts`; an explosion's knock comes in its own packet, which
mineflayer reads right) (fixed: since the code of 17 December 15:10; scenario `knockback`, see
Testing, old 0 of 2, new 3 of 3, carried 0.86 to 0.95 blocks back; not yet in a live run). On that code, before the water fixes below (which change only leave-water), the fight scenarios `zombie-crowd-kit`, `wither-one-mid`, `wither-pair-light`, `wither-blaze-bridge`, `piglin-chase`, `piglin-pair`, `piglin-low`, `pillar-ghast`, `pillar-blaze`, `pillar-archer`, `pillar-archer-no-shield`, `penned-pair`, `wall-hit`, `tower-blaze-far`, `tower-ghast-bow`, `ghast-strike`, `window-crowd`, `enderman-water`, `three-zombies-sword`, `creeper-flee`, `skeleton-unarmed`, `perch-edge`, `hide-on-pillar`, `wither-trio-blaze`, `zombie-fight`, `chicken-jockey`, `bridge-ghast-above`, `bridge-ghast-level` and `tower-ghast` passed, 1 run of each (`zombie-crowd-kit` 2 of 2); `perch-walls-twice` lost one netherrack more than it allows for (see Testing).

Digs the server dropped: mineflayer, when it has dug a block, sets that block to air in the bot's
own world at once, and its dig ends there, without waiting for the server. The game's client numbers
each dig and placement it sends, and when the server acknowledges a number with nothing sent for a
block changed before it, puts that block back as the server has it; mineflayer numbers no dig, sends
every placement as 0 and puts nothing back. The server counts a dig by its own ticks: a dig whose end comes with less than 70 % of
its time gone by that count (on a server running behind, for one) it finishes later, when the time is
up, but while one block waits so it drops the end of another dig without a word. So when the bot dug
the two blocks of a tunnel step one after the other, the second could stay stone on the server and
air in the bot's world: the bot walked into rock it took for air, and put blocks into cells the
server held as stone. The server refuses such a block and sends the cell's state back, and mineflayer
took the change from air to stone for the block placed. Recording 91's bot, in a stone tunnel 1 wide
and 2 high at y 12 whose last step had not moved it, failed its stone pickaxe at 14:59 with "Placed a
crafting table but it is out of reach", most likely so: the check below gives the same error on the
code before. The bot now numbers its digs and placements as the game does, notes each block it ends a
dig on, and puts back what that block was when the server acknowledges the dig with nothing sent for
the block or its chunk (`installDigAck` in `src/bot/digAck.ts`); a block the server breaks a moment
later comes back for that moment, as in the game. A placement whose cell then holds some other solid
block fails, naming it, rather than counting as the block placed (`placeAt`; a unit test covers the
names it takes for the block placed) (fixed: since the code of 17 December 15:59; scenario `dig-ack`,
see Testing, old 0 of 2, new 3 of 3; `dig-ack --case table`, old 0 of 2, new 3 of 3; `dig-ack --case
walk`, old 0 of 2, new 3 of 3; not yet in a live run).

Block searches: mineflayer's `findBlocks` skips a 16x16x16 chunk section whose palette doesn't hold the
block, but reads all 4096 blocks of a section with no palette, and prismarine-chunk stores a uniform
section (all air above ground and in the End's void, all stone deep down) without one. A 160-block
search in the End read about seven million blocks and froze the bot for 8 seconds, long enough for an
enderman to kill it while no reflex ran (found with Node's CPU profiler). Uniform sections get a
one-entry palette when the bot starts (`src/bot/fastSearch.ts`).
Path searches: each step of the pathfinder's search (about 40 ms of a tick) reads the same cells many
times over, its own moves and then the bot's cost hooks (lava beside, drops, water overhead, edges),
and each `bot.blockAt` builds a new block object from the chunk. On the rod-walk ground (a blaze rod
on a wall top 14 blocks from a floating netherrack perch; `npm run test:rod-walk` below) the search ran
out its 10 s after 7103 nodes with no way found, and a CPU profile put about 18 of the walk's 27 s of
searching in `blockAt` and the block objects it made. While a search step runs, `bot.blockAt` now
answers from a cache that lives for that step only (nothing in the world changes in the middle of
one), and the same search opened 10559 nodes in 4.9 s and found a 79-move way round
(`src/bot/searchCache.ts`). Checked on tower-place (5 of 5 rounds), corner-hole (walk and keys),
bridge-drop and hill-walk: all passed. The rod walk itself still failed: see the rod-walk check.
A search that has not ended is no longer thrown away for a block the walk digs or puts down
itself as planned. The pathfinder starts its search over whenever a block near the path changes,
its own planned digs and blocks too, and where a search takes seconds the bot meanwhile follows
the best part of a path found so far, digging and putting down blocks as that part says: on the
rod-walk ground no search got to its end, and the bot put down and dug out the same few blocks by
its perch over and over (800 plans in 40 s, still 13 blocks from the rod at the end; `--events`). Now, while the last plan was part-way, the
change it planned, at a cell it was digging (now with no collision box and no liquid) or putting a
block into (now a full block), is passed over, once and within 30 s, and the search goes on; any
other change near the path still starts a new search (`src/bot/ownChanges.ts`). Once a search has
ended, its own blocks start it over as before: the pathfinder plans each move against the world as
it was at the search, and the blocks the walk digs and puts down make later moves of the same plan
wrong (a block to put down where one now is), which starting over puts right. Passed over always,
the tower in tower-place got no higher after its first blocks in 10 of 13 rounds, and portal-lava's
tunnel under the lava stood 8 s at a time "placing" and failed 3 of 3; the old code passed 10 of 10
rounds and 3 of 3. Waiting at the first dig or block of a part-way plan for the search to end
was tried too and dropped: on the rod-walk ground no search ended within 5 s, and the bot stood
and then dug as before. Recording 84's bot started over 47 times at changed blocks on one walk to
diamond ore and stood stuck there 25 s; whether those were its own blocks its log does not show,
and that walk was not reproduced.
Reach for a walk to a block to dig is measured from the eyes. The pathfinder's look-at goal, which
ends such a walk where a face of the block is in sight and within reach (4.5), measured from the
cell the feet are in to a point 1.6 over the block's corner: from the feet up past the block, where
it means the eyes to the block. A block over the head came out 3.2 blocks further off than it is,
so a log 3 over the feet was out of reach from every cell of flat ground. Side run 18's bot, at its
first tree, took the three logs at its feet and head, stood in the trunk's own column under the
fourth (1.4 over its eyes) and searched 20 s for a spot to take it from ("no way" twice, 202 and 201
plans), then gave the tree up with 3 logs of the 6 it was sent for. The test now measures from the
eyes in the cell to the block's middle, as the skills' own reach check does, and keeps the face
check: a ray from the eyes to the middle of a face turned toward them hits that block first, within
reach (`src/bot/lookReach.ts`; the walks of `GoalMineAt` and of collectBlock both end on it)
(fixed: since the code of 17 December 09:00; scenario `tree-reach`, see Testing, old 0 of 2, each 3
logs of 6 in 51 s, new 3 of 3, each 6 of 6 in 23 to 28 s; unit test `a log 3 over the feet`, which
fails on the code before; not yet in a live run). On the new code
the checks `iron-deep`, `cave-logs`, `ore-beside` and `branch-mine` each passed (1 run of each).
`mineBlock` asks `findBlocks` for up to 64 more blocks than it has already given up on, not just 64.
`findBlocks` returns the nearest first, so 64 stone blocks on a sea bed too deep to dive for filled
the list every time, and the stone under the sand beside recording 45's bot was never seen. This fix
rests only on that recording's log: no test covers it.
A tree seen past 48 blocks that a walk never got to is not walked to again, nor any other log of the
same tree, and a walk to one that ends more than 16 blocks short marks it too. In a scripted game
that started in a desert, `mineBlock` walked 46 blocks to a tree it had already failed to reach, gave
up, `explore` took it 46 blocks back, and it saw the same tree again: 8 times in 2¼ minutes
before the game was stopped (a unit test covers the skip; a rerun from that start went another way
and did not meet that tree).
With a stone pickaxe carried, netherrack and nylium are dug with it even when there is a diamond
pickaxe: a stone pickaxe digs netherrack in 3 ticks to diamond's 2, beside the 5-tick pause between
blocks either way. Recording 50 wore its diamond pickaxe out tunnelling towards a spawner with a
stone one in the bag (`src/bot/toolEconomy.ts`; a unit test covers it).
Past the iron pickaxe the planner keeps two stone pickaxes for plain rock, not one, as a player
carries a spare: with one, each time it broke in the middle of a call, the iron pickaxe dug the rest
of that call's rock. Side run 17's stone pickaxe broke in the middle of a call five times in 39
minutes, and its iron pickaxe wore out at y −50 on the diamond tunnel, with no iron left for another
and iron rare that deep; it explored 39 blocks back up to look for some. The second is made only
from wood beyond the first one's sticks (and the diamond pickaxe's while that is still to make)
(fixed: since the code of 17 December 09:00; unit test; not yet in a live run).
Walks keep out of soul fire, campfires and berry bushes too (the pathfinder's own list has only
plain fire and lava). Each health loss goes in the debug log with what the bot could tell of its
cause: a mob's hit, lava, burning, a fire block, a fall, no air, hunger. Recording 50 lost 9 health
in 10 s in a crimson forest with nothing in its log; only the frames showed it burning.

Two places where a mineflayer plugin stops for good, and the watch that gets it going again:

- mineflayer-pvp swings on a tick counter, and when one of its swings fails part-way (its target
  changed or was stopped between the shield coming down and the hit) the counter is left below zero
  and never swings again for that target. The bot stood beside a wither skeleton for seven seconds
  without hitting it and died. The fight now watches for its swings, and with the mob in reach for a
  second and no swing for 1.5 s it hits by hand and restarts the counter (`PvpWatch` in `src/bot/combat.ts`).
- mineflayer-pathfinder waits for each block it breaks on its path before it takes another step, and
  mineflayer drops a dig's listeners when the bot dies or changes dimension. A bot that died while
  fleeing through a block came back in the Overworld unable to walk anywhere: every walk timed out
  for the rest of the run. When the pathfinder says it is digging and nothing is being dug for 3 s,
  the bot clears it (`src/bot/digWatch.ts`; reproduced against the server: stuck for good without it,
  at the goal in 6 s with it).

`craftItem` does not use mineflayer's `bot.craft()`: on 26.1 servers its predicted clicks drift out
of step with the server and crafts produce nothing or strand items in the crafting grid. The agent's
own version (`src/bot/crafting.ts`) waits for the server's state after every click.

Walking goes through `gotoGoal` (`src/skills/helpers.ts`), which also works around
mineflayer-pathfinder: its `goto()` resolves as if the bot had arrived when it finds no move at all
(boxed in, or the goal cut off), so a walk only counts if the goal was reached; otherwise the skill
says there is no way there. That resolve also leaves the goal set, and a search the pathfinder has not
finished goes on in the background, so a walk that had "found no way there" set off on its own a
moment later and dug while the next skill dug, each dig cancelling the other: going down a shaft
beside a ravine, every dig down stopped after 1 to 3 blocks with "Digging aborted" (the drop-ahead
test in the `travelTo()` row). The walk now drops its goal as soon as it is over. A walk that has
been digging one block, or putting one down, far longer than that takes (five times the dig's own
time and 2 s more, 6 s at least; 8 s for a block put down) gives up with "Stuck:", saying on what:
recording 65's bot stood 24 s at a time "digging" a cobbled deepslate block its diamond pickaxe
breaks in half a second, and 24 s "placing" on a pillar it could not jump up. Checked by a unit test;
the bridge-up and climb-bare checks pass with it, and the step-shaft check reached 15 of 15 with it
and 15 of 15 with the code before, run one after the other. A walk stopped
in mid-jump (time up, or a reflex taking over) keeps
going forward until it lands, so a parkour jump over a gap isn't cut short into the gap. The
pathfinder may fill a hole a block or two deep to walk over it, but it doesn't bridge over a deeper
drop, the void or lava: it places the floor block without sneaking, and when the placement fails it
has often stepped off already (a bot walked off that way 37 blocks above the Nether's floor).
Over a dip 4 to 6 blocks deep it may bridge after all, at a cost of 3 more a block, where what lies
under the block is ground that does no harm to land on (a fall from it costs at most 3 health) or
water, and only above 12 health: never over lava, magma, pointed dripstone, fire, a campfire,
cactus, a berry bush, powder snow or a wither rose (`bridgeCost` in `src/bot/createBot.ts`). The
rod-walk check's straight way crosses such a dip, and its way round is over 70 moves (see the
rod-walk check).
For the same reason it jumps (parkour) only over gaps with a floor within 3 blocks below, never
across a ravine or off a cliff (a bot that had just respawned hopped at a cliff edge and fell 50 blocks).
It plans a diagonal jump up a block only with both corners clear: past a solid corner, under leaves
that cut the jump short, the bot's body caught on the corner and it dropped back, and the planner
planned the same jump again. Recording 41's bot stood that way in a hole one block deep by its
crafting table, under an oak's leaves, for seven minutes, while a straight jump up to the north was open.
Nor does it sprint-jump or walk-jump where the flight passes over a deeper drop: it takes a point of
its path as reached while still in the air, and when the next point needs a block broken or placed it
stops the bot dead there and puts it back over the middle of the block; a bot crossing the basalt
deltas was stopped in mid-air over a crevice that way and fell 27 blocks (`guardJumps`,
`src/bot/edge.ts`). Nor does it sprint, walk or jump down to a point that it reaches in the air going
so fast that, letting go of the keys there, it would go on past the floor and down a drop deeper than
it may take: recording 62's bot, walking back down its own staircase to its furnace, jumped down a
step one block high with a shaft it had dug earlier just past the step; its feet touched the far
edge of the step's floor for a tick and it went on 27 blocks down the shaft. Whatever is moving it (a path over ground that has changed, a fight's footwork,
a knock-back), on the ground the bot crouches as a player does when its next step would go over a
drop deeper than the pathfinder may take, or onto lava, and crouching keeps it from walking off
(`guardEdges`; a bot on the pillar it had built 64 blocks over the lava sea walked off its side).
Both measure a drop from the level of the bot's feet, and on soul sand (7/8 high), mud or a slab its
feet are in the top of the floor's own cell, so they count a cell up there (`standLevel`), as the
pathfinder does. Measured from the floor's own level, a step up onto the next block of soul sand was
a drop wherever the floor was one block thick: under the step's block, at that level, is the open
cave. Side run 10's bot, with no pickaxe, stood on such a floor where two of its own tunnels met, and
every jump up the step was refused; the pathfinder let go of the keys, and the tunnel the walk fell
back on was planned a block low, out over the cave ("Nothing solid next to it to place against").
In 10 minutes there its 12 calls to `travelTo` got it 9 blocks nearer its portal, 9 of them 0
blocks. On the spot rebuilt from that run's saved world (`npx tsx test/integration/soul-stuck.ts`,
fixtures/soul10.json), 2 calls got it 0 blocks nearer its portal before and 23.6 after.

The bot moves by its own physics engine (prismarine-physics), and the pathfinder tests its moves with
the same engine. That engine's step up, unlike the game's, looks for head room over the bot's own spot
only: it lifts the bot the whole 0.6 a step allows and then moves it on, and under a ceiling two blocks
over the step the head is then in the ceiling and the move is refused, though the step itself is an
eighth of a block. The game lifts the bot just onto the step's top (it tries the heights of the block
tops in reach, lowest first). Recording 87's bot stood on soul sand in a Nether cave, netherrack an
eighth higher to the east and a netherrack ceiling two blocks over that, from 85:29 to 88:36: every
walk east to the next point of its own trail, and a tunnel leg, ended "had not moved", the pathfinder
holding the forward key up because its walk and jump tests all said no, until a turn of exploring led
it off another way. A tick on the ground that ends against something is now taken again from the
lowest block top in reach no more than 0.6 over the feet that the bot fits on, with nothing to fall,
and kept if it gets the bot further across and onto that top; else the tick stands as the engine made
it (since the code of 17 December 02:41; `installStepUp`, src/bot/stepUp.ts, for the bot's moves and
the pathfinder's tests alike) (fixed:
the game's step up; scenario `soul-stuck --case rec87`, old 0 of 2, new 3 of 3). On the spot rebuilt
from that run's saved world (fixtures/soul87.json), with what that bot carried, each run makes two
walks to the next point of its trail: with the code before, all four walks of two runs took 13 s and
ended where they started; now both walks of each of three runs got there, 2 s for the pair. Side run
10's spot gave 23.0 blocks in two calls, against 23.6 before. A unit test walks the engine through
recording 87's spot with and without the step, and checks that a wall a block high and a lip under a
ceiling too low to stand under are still not climbed, and that a slab under open sky is walked up
tick for tick as before.

The pathfinder's full stop (at every stop of an action or a reflex, see `haltBot`, and at the end of
a path) puts the bot back in the middle of its block once it is 0.2 off it. A bot crouched at an edge
stands with its middle out past the edge, so the middle of its block is out over the drop: side run
12's bot hung crouched so at the edge of a hole two blocks deep to lava by its portal's doorway until
its turn ran out, and the stop put it in the hole. A stop that would put the bot off its footing and
over a deep drop or lava now leaves it where it stood (`holdEdge`, in `haltBot` and in the edge
guard's tick, for the stops the pathfinder makes itself). Stops made between ticks were still let
through: a walk's goal dropped after the pathfinder was told to stop (as every walk is dropped when
its time runs out) runs the full stop at once, outside the tick. Recording 73's bot, walking through
a basalt delta 20 blocks over the lava sea at the end of its turn, came down off a hop onto the edge
of a block, its middle just past it over an open cell; the next picture had it in the middle of that
cell, and it fell into the lava and burned to death with all it had (which stop it was, its log does
not say). The full stop lets go of the keys first (`bot.clearControlStates`), so the footing is now
taken there, at every full stop, and looked at again as soon as the code that let go has run
(`guardRecentre`, in the edge guard). In the recentre-edge check
(see Testing) the code before put the bot in the lava 2 runs of 2; now it stayed on its block, 3 of 3.
A bot in the air was still let be. Recording 78's bot, sprinting west after the coal it had just dug
beside its own shaft 25 blocks deep, came down into the coal's cell, open a block further down, and
a twentieth of a second after the record of its position has it in the air with its middle just
short of the shaft's cell, it has it in the very middle of that cell, where the full stop puts a bot
(which stop it was, its log does not say); it fell to the bottom and died. A stop in the air that
would put the bot over a drop deeper than the pathfinder takes, or over lava, from where it would
have come down on a floor, now leaves it where it was too (`holdEdge`, `landsWithin`; fixed: the
shaft-lip check, see Testing; old 0 of 2, both down the shaft, new 3 of 3, on the step;
recentre-edge, portal-hole's halt and step-shaft passed with it, and portal-hole's door 2 of 3, as
the code before did 1 of 2 on the same busy machine).
A jump the walk had pressed was still made after the stop. mineflayer queues a jump each time the
jump key goes down and makes it at the next physics step even with the key let go (getting down
off a pillar, 5 of 13 test bots so jumped off its top with the key let go), and the pathfinder
presses its keys just after a step, so a stop made between steps, as every reflex's is, left the
jump pressed in the last step to be made after it, on with the walk's speed, which on the ground
dies in a few ticks. The full stop now drops a queued jump too, on the ground; a jump already in
the air is carried on to its landing as before (fixed: since the code of 17 December 13:20; unit
test; not yet in a live run).
And a walk whose last plan the pathfinder
had cut short for a tick (a "partial" plan) left that search going after the goal was reached: each
tick it handed back the goal's point, the bot was "there" within 0.35 of it, and the pathfinder
stopped it in full (keys let go, speed zeroed, back to the middle of its block once 0.2 off it), so
whatever the bot then did by itself was undone every tick until the next walk. The search now ends
with its goal (`endSearchOnArrival`, `src/bot/halt.ts`). Both were found with the portal-hole check
(see Testing).
Crouching held the bot at an edge only where mineflayer's physics, which the bot runs, saw the
edge. In the game a crouched player stops where its body would no longer be over a floor; the
physics counts a floor the body only touches at its side, as at the corner of two floors with a
hole between them. Recording 82's bot, walking down a hillside on its way to make a bed, stood
on grass at the edge of a hole 25 blocks deep with a dirt bank two high to the east, and its walk
took a diagonal step north-east past the bank's corner: the pathfinder plans one wherever either
cell beside it is open, and does not look at that cell's floor. Pressed against the bank and
crouched by the edge guard, it slid north along it until its body was wholly over the hole, its
feet touching the floor to the south and the one to the east only at their edges, and it fell to
its death 4:28 into the run. A diagonal step past a solid corner is no longer planned where the
open cell beside it is over a drop deeper than the walk may take (the walk goes round another
way), and a crouched tick that takes the bot off a floor it stood firm on, out over such a
drop with nothing under its feet, is undone (`keepCrouched`, in the edge guard; fixed: scenario
`corner-hole`, see Testing: holding the keys along the bank, old 0 of 2, both fell 21 blocks, new
3 of 3; a walk past the corner reached the far side on the code before as well, 2 of 2, so the
planner's part is checked by the scenario only in that it does no harm).
A walk that runs out of time halfway through digging a block now finishes that block first, as a
player does, if the action has the time: it waits for the dig's own expected time (at most 20 s
more), once per block, and only for a block it started before its time was up. Cut short, a dig is
lost: the next walk starts on the block again from nothing. Side run 12's bot, its pickaxes worn
out 3 blocks over its portal at y -52, started on cobbled deepslate (17.5 s by hand) in walk after
walk of 6 to 12 s to the portal's doorways, and never got one block out in 37 minutes. In between,
each "recover items" that failed three times sent it up 4 blocks with `climbUp`, and the next turn
sent it back down toward the portal. In the hand-dig check (see Testing), four 12 s walks on the
code before got none of the 3 blocks of deepslate dug; now the third walk got there, each walk
finishing one block (3 of 3 runs).
In the Nether and the End a step on the edge of a drop of 5 or more costs a little extra, so paths keep
off cliff edges where there is another way (an enderman knocked a bot off a ledge 50 blocks up), and
in the End every step into or beside a cloud of the dragon's breath costs a lot, so walks go round them.
The pathfinder won't walk through fire either, and fire on netherrack never burns out, so a patch of
it on a one-block bridge or in a tunnel shuts the way: with no way there and fire within reach,
`gotoGoal` punches it out, as a player does, and tries once more.
Digging by hand is slow (a stone block takes 7.5 s with no pickaxe), and the pathfinder counts it as
only a little dearer than walking round. A bot that respawned with nothing beside a mountain spent 8
minutes on plans through the rock: the search timed out ("Took to long to decide path to goal!"),
and the plans that did finish moved it a few blocks each. Now a step that breaks a block taking more
than 4 s with the best tool the bot carries is no step at all (`src/bot/slowDigs.ts`), so it walks
round the hill as a player with bare hands does. Only when that leaves no way there does `gotoGoal`
try again with such digs allowed. Here is a check against the server (`npm run test:bare-walk`),
from that bot's spot, heading for a log 65 blocks up the mountain:

| Settings | Distance walked in 45 s |
| --- | --- |
| Old | 61 blocks |
| With the rule | 90 blocks |

Neither reached the log. A walk that times out or stalls now says in its error what the pathfinder
was doing: how many plans it made, whether the last was partial and how many moves it had, and
whether the bot was standing, digging or placing a block.

Down a hole it dug, with a pickaxe, `gotoGoal` climbs out first when the place it is going to is out
under the sky (nothing but trees over it for 30 blocks) and further across than the hole is deep:
`climbUp` to the open sky, then the walk over the top, as a player leaves a mine. A hole is the foot
of a shaft open to the sky whose first place to step out on is 4 to 32 blocks up, or a low tunnel
under rock with the ground 4 to 32 blocks over it (`dugIn`, `src/skills/progression.ts`). Left to
the pathfinder, the walk tunnelled at the bot's own level, and every block it dug started its search
over. Recording 49's bot, at y 63 at the foot of the stairs it had dug down for iron under a hill
whose top is at y 82, went for water in the valley 35 blocks west and tunnelled 9 blocks in 15 s,
then the same again for a second source beside it; its next turn, an explore, dug 39 blocks in 57 s.
With bare hands the rule stays out of it (the walk finds no way through stone at once, and the skills
that called it climb out themselves, 7.5 s a block), and so it does for a place further down than
across. At the top of a shaft open to the sky `climbUp` now also pillars the step that leaves the
bot flush with the ground, where it used to start a staircase into the wall a block lower. And
`explore` stops within 2 blocks of the spot it heads for:
5 of 8 explores in the check below, a block short of it, stood at the foot of an acacia until the
walk was stopped as stuck or out of time. Checked against the server (`npm run test:mine-out`,
below).

High up in a tree (standing on leaves or logs with the ground 8 or more blocks down, `upATree`),
`gotoGoal` gets down first, as a player does: onto the top of the nearest trunk that goes down to the
ground in logs (dug into from the side when the bot stands beside it, as on a branch), then straight
down it a log at a time, each a drop of one (`downFromTree`, `src/skills/progression.ts`). A log takes
about 3.5 s by hand, so a giant jungle tree takes two calls; when the time runs short the walk stops
in the shaft, and the next call digs on. The pathfinder drops 3 blocks at most and does not climb
vines, so from the top of a giant jungle tree no walk led down: the spider check's bot (see the bow
paragraph) twice got up on one at -12000 8000, once spending three calls "looking elsewhere" from
the same spot on top of its leaves, once walking off at 19 blocks and living on 4 health, and once
dying of the fall. `dugIn` also took the leaves over a branch for the top of a shaft ("7 blocks down
in the ground") and climbed on up to them; a tree is not a hole now. `test/integration/tree-down.ts`
builds a giant jungle tree (a trunk two by two and 30 high, leaves 24 to 26 up) and puts the bot on
its leaves with no axe: on the code before it stayed up there 2 times in 2, every walk "no way
there"; now it dug down the 27 logs in two calls, about 105 s, with no damage, 4 times in 4 (one
scored a FAIL by an earlier version of the test, which measured from the tree's foot after the walk
went on up a hill). At the real tree the spider check's bot dug down from y 123 to y 96 in its first
two calls.

The pathfinder drops 3 blocks at most (a fourth costs health). Recording 28 came back from a death
onto the crown of a tree whose trunk it had cut at the start, 6 blocks over the ground with nothing
under the leaves, and spent 450 turns in 7 minutes there: every walk, for logs, stone or anywhere,
was "No path to the goal!". When the search gives up having looked at fewer than 1500 places (shut
in, not cut off from a far goal), `gotoGoal` tries once more with drops of up to 8 blocks, as long
as the fall would leave the bot 14 health or more, as a player jumps down off a perch.

Recording 69's bot stood on the lowest block of a one-wide pillar of its own, open air under it, 5
blocks over the stair rail beside a blaze spawner, and every walk to the spawner ended within 3 s as
"Found no way there": 8 in 2 minutes, after which it left 7 blazes there. With no drops the search
finds no first move that gets it closer and runs on past one tick, and `pathfinder.goto()` took the
first tick's empty plan, the search not yet done, for having arrived. `gotoGoal` now waits for the
search itself, and a bot on a perch (open air 4 blocks down under every side and under the block it
stands on) with its goal below and health for a drop of 4 or more walks with drops from the start.
On the pillar rebuilt from the recording's saved world (`npx tsx test/integration/pillar-camp.ts
--server-cmd <a test server's cmd.txt>`, in its Nether), the code before failed the walk from the
pillar's foot in 0.1 s, and its camp waited on the pillar as in the recording; the new code walked
there in 2.8 s (health 20, lowest 18) and its camp got to the stand beside the spawner. From the top
of the pillar, 14 blocks up, both dig down it and run out of the walk's 15 s.

A walk counts as arrived only on something, never in the air. The pathfinder counts the goal reached
by the cell the bot's feet are in, at the top of a jump too, and a plan made mid-jump starts from that
cell. In the bridge-up test (`npx tsx test/integration/bridge-up.ts`: from an island in a lava lake
up the brick support of a fortress bridge to its deck, with no blocks but what it digs) the bot can
end in a hole of its own one block deep in the deck, right under its goal. In the runs traced, the
walk out jumped, was "reached" in the air, let go of the keys, and the bot fell back in, a block too
low, and the turn gave up. Runs ended in the deck a block too low in 2 of 10 on the code of 5fd9d89
and 4 of 24 on 404bb25. A walk reported reached mid-air now waits to land and walks again if it came
down elsewhere (still 1 run of 12 ended so: both its turns ended with the bot a block up over the hole, and it came down in it), and the goal
the pathfinder is given leaves out the bot's own cell while it is in the air: 12 runs of 12 got onto
the deck.

The pathfinder builds with throwaway blocks (dirt, netherrack, basalt, blackstone, nether bricks,
andesite, diorite, granite, tuff), and with cobblestone or cobbled deepslate only beyond the 24 kept
for tools and a furnace (basalt, blackstone and nether bricks since recording 56, whose bot stood at a
drop in the Nether with 63 nether bricks it would not build with; the wart blocks of the Nether's
forests since recording 62, whose bot, on a perch with 18 of them and nothing else, counted them as
junk: the legs it tunnels and bridges with stopped at "a gap ahead" every way, call after call, 7
blocks over a fortress's floors. In the approach-down test, that perch with that bag, the code before
was still on the perch after 113 s in 2 of 2 runs; with wart blocks to build with it bridged off it and
built down to the floors' level in 16 s, in 2 of 2; and soul soil now, of which a blaze bench bot
dug 19 on its way across a soul sand valley and dropped them as junk before it ran out of blocks on
its bridge there: unit test, not yet in a live run); the list is
brought up to date with what the bot carries before each walk (`src/bot/scaffold.ts`). Recording
39's bot, its stone pickaxe broken in rock at y 60 with the trees at y 72, had 67 cobblestone and
dug stone by hand instead of building up. Even with blocks it could use, no tower went over 3
blocks: the rule against bridging over a drop looked for a floor within 3 blocks under each block
placed, and a pillar's floor is the blocks it has yet to place. Towers are now left out of that
rule. And a walk that digs or builds on one spot gets 50 s, not 25, when it is digging rock by hand
(7.5 s a block). Checked against the server (`npm run test:pit-out`, below).
No block the pathfinder plans goes into a cell the bot stands in when its search begins, but by a
tower step, a block put under the bot as it jumps (`src/bot/towerPlace.ts`). To climb a step it has
to build, the pathfinder steps aside, puts a block in the cell it left and jumps onto it. Its search
often runs over several ticks, and when a fuller result comes in it drops from the front the steps
it takes as done, the step aside among them whenever the bot is nearer the next step than that one.
The bot, still in the cell, then put the block into it, the server turned it down (a block is not
put into a player), and the pathfinder planned the same again. Recording 82's bot, walking back to
its death spot 50 blocks off, stood for 8 to 9 s at a time on a block it could not put down
("Stuck: placing for 8s ... and it does not take", 8 to 21 failed placements a walk, five walks),
was shot dead by a skeleton on the way and lost its things; a pearls bench bot failed 50
placements on one walk to a warped forest in the Nether. A placement into the bot's own cells that
still comes fails at once, with no packet the server would turn down, and a tower block is sent only
once the server has the bot's feet above its cell, the look snapped to the block's top rather than
turned (mineflayer turns the head at most 0.15 rad a tick before it sends, half a jump from straight
ahead to straight down) (fixed: scenario `tower-place`, see Testing; old 1 of 6 rounds up, 5 to 28
failed placements a round, new 5 of 5, none failed; not yet in a live run). Recording 84's bot, on
that code, still started walks over on failed placements: 57 times on one walk to water and 119,
160 and 164 on three walks to ore in a mine, none of the four getting there. The pathfinder drops
the error and plans again, so what failed was not in the log; a failed placement is now logged with
the block held, the cell, what is in it, the bot's position and the error, one line in 3 s at most
with the count of the rest.
No walk digs a block with lava over it or beside it: the pathfinder has a check for that, but
collectBlock turns it off for good on the first block it mines.
Nor one with water under rock over it (a flooded cave or tunnel: going up from that water it ends at
rock, or goes on past 12 blocks, with no air to come up to), unless the bot is under water already,
when digging may be its way out. Such water beside a dig costs 30 more, and open water over or
beside one 10 (a pocket of water in the rock is how a bucket gets filled down a mine); a swim
through water under rock costs 20 more a block. Recording 70's bot, back from the Nether at 2.3
health with nothing to eat, stood in a pocket 23 blocks down with a flooded cave all round it a
block over its head; its climb out failed ("water every way"), the walk that followed dug a block
under the cave's water, and it swam up into the cave, found no air within 16 blocks and drowned
with its 7 blaze rods (`npm run test:aquifer`, below).
`pathfinder.goto()` takes an empty plan (no way there) for having arrived. `gotoGoal` already knew
that, but mining walked with collectBlock, which then dug at the block from where the bot stood.
The server ignores a dig out of reach: recording 39's bot "broke" 3 logs 10 blocks over its head in
each of its last six turns without moving. Within reach behind rock the block breaks (the server
checks distance, not sight), and its drop lands out of reach. Now `mineBlock` walks to the block
with `gotoGoal` and leaves collectBlock only the dig; a block still there after it counts as out
of reach. A stage run from nothing to the iron pickaxe on this code passed 10 of 10 milestones in 19
turns and 7¼ minutes, with no block it went for out of reach or left unbroken.
The spot mining walks to (`GoalMineAt`) is one that sees the block now, or one beside it at the
feet or the head, or under it: the tunnel the walk digs there bares it. The pathfinder's own goal
looks along the world as it is, so for an ore shut in rock no spot was an end, the search ran its
10 s out each time, and the bot dug two blocks a plan towards it: recording 40 spent 30 s on an
iron ore 13 blocks off through stone and then gave it up.

### Starting over after a death

A death far from the items leaves the bot at its bed, or with no bed at the world spawn, with
nothing, and with no effects, as the game clears them: mineflayer keeps one entity for the bot
across a death, and the effects on it stayed (recording 80's bot, killed by a wither skeleton in the
Nether, was still counted as withering 9 minutes later in the Overworld, and the flee reflex ran it
from a skeleton and a zombie at 13 health). The bot now clears them when it dies (fixed; scenario
`effects-death`, old 0 of 2, new 3 of 3; not yet in a live run). (The test harnesses start a player at a random spot, so they make that spot its spawn
point, and the timelapse also the world spawn, as in a new world; before that a death respawned
the bot thousands of blocks from everything it had.) Some milestones say what
must still hold once they are done (a stone or better pickaxe, a sword or axe, food worth 8 hunger
points, an iron or better chestplate and a shield, a diamond pickaxe while the obsidian is still
to come, and 10 obsidian until the portal is lit), and when one of those no longer holds in the Overworld, the agent works on that milestone
again, worded as "(again)", before going on with the current one, as a player makes a pickaxe and
a sword and finds food before anything else. The scripted plans start the pickaxe from wood when
there is none, and a plan for the Nether with no portal on this side (none saved, as when a test
starts in the Nether) builds a new one: obsidian cast with two buckets, flint and steel, the frame.
Recording 63's bot lost its diamond pickaxe in lava at the obsidian stage and made stone tools, an
iron sword and armour again; then, from 68:21 until it was stopped 8 minutes later, every turn failed
at once: 436 obsidian turns ("Obsidian can only be mined with a diamond pickaxe") and, after every
third, a tunnel turn that went nowhere. It now goes for the diamond pickaxe again first (a unit test;
not yet seen in a run). Until the portal is lit, 10 obsidian must still be carried (or a lit portal
be within 16 blocks, or obsidian within 12, a frame up and out that `buildNetherPortal` lights), and
short of that, the iron and diamond pickaxes to cast and mine more with: recording 78's bot fell down
its own shaft 19 s after its 10th obsidian and lost all of it, made its pickaxe, weapon, food, armour
and shield again, and from 48:07, around the bed and the bow it had set aside earlier, failed turn
after turn on "A portal frame needs 10 obsidian (have 0)", 330 of them by 99:44, when it was stopped by hand (fixed: unit test; not yet in a live run). Until the blaze rods, a bow with 8 or more arrows (or 8 snowballs) must
still hold too, as a player does not go back to a spawner with only a sword: recording 73's bot lost
its 32 snowballs in lava, came back with a bow it made but no arrows, and sat walled in by a spawner
for an hour with 7 to 13 blazes about, killing none. Until the blaze rods, a gold helmet must be worn
too: the fortress is reached across the Nether's wastes, where piglins live, and recording 75's bot,
which lost its helmet in lava at 67:14, made its pickaxe, sword, food, armour and bow again and went
back through the portal at 98:32 in an iron chestplate alone, toward a fortress 280 blocks off. For
that, `makeGoldHelmet` makes an iron pickaxe first when it has none (gold ore drops nothing to less),
and with no gold ore within 48 blocks it digs down to y -16, where gold is most common; the turns it spends
with no gold ore within 32 blocks and no gold carried count toward giving it up only after 12 (unit
tests). In two live checks (`--from blaze_rods` up on the surface with a stone pickaxe, iron armour,
a bow and arrows and no gold, 14 turns) both bots made an iron pickaxe from iron they mined, dug
down to gold ore (at y 27 and y 22) and wore a gold helmet at their sixth turn, 5.5 and 4.5 minutes
in, with no deaths. Gold nuggets count too, nine to an ingot: the Nether's gold ore drops them, and a
bot picks them up on its way about. They are kept, up to 45, while no golden helmet is had, not
thrown out with the junk; with five ingots' worth carried the helmet is made in the Nether as well,
where before it was put off there whatever was carried, and in the Nether with less `makeGoldHelmet`
says how much is carried and mines nothing there. Below y -40, where branch mines run into lava and
the deep dark, it climbs to y -16 before it looks for gold ore. Recording 88's bot, its helmet lost
in a death, had it set aside twice with no gold ore in reach (down at y -57 the one ore it saw could
not be walked to, sculk and lava every way), and a piglin killed it in the Nether with 23 nuggets in
its bag (fixed: since the code of 17 December 08:09; scenario `nugget-helmet`, makeGoldHelmet in the
Nether with 45 nuggets, a diamond pickaxe and 4 logs, old 0 of 2, each trying to dig down out of the
Nether with the nuggets untouched, new 5 of 5, the helmet worn after 14 s, and 1 of 1 with a crafting
table carried in place of the logs; with 27 nuggets it stops with "3 of 5 ingots carried"; unit tests
for the set-aside and the keep; the climb from below y -40 was checked on a server later, with
`gold-deep` below; not yet in a live run).

```bash
npm run test:nugget-helmet
npm run test:nugget-helmet -- --wood crafting_table
npm run test:nugget-helmet -- --nuggets 27
```

Before, with no gold in sight, `makeGoldHelmet` first walked back to the portal if that was cast
under y 16 and more than 16 blocks off, and only then dug down or climbed. Side run 18's bot, its
portal at y -55, walked back to it at each call and branch-mined the same tunnel east from it, four
calls with no gold showing; the helmet was set aside and the bot went into the Nether bare-headed,
where piglins and hoglins killed it. The walk to the portal came first, so the climb from below
y -40 never ran while the bot was more than 16 blocks from its portal. Now there is no walk to the
portal: from above y -8 it digs down and from below y -40 it climbs, to y -16 either way (fixed:
since the code of 17 December 10:48; scenario `gold-deep`, old 1 of 2, new 3 of 3; not yet in a
live run). The scenario fills deepslate 41 blocks across at x/z 6450 from y -60 to y -8, with a
pocket at y -55 for the bot and eight deepslate gold ores at y -16 and -15, 6 blocks off north,
south, east and west, none in sight from the pocket, and a remembered portal 18 blocks east at
y -55. It gives the bot an iron pickaxe, a furnace, coal and a crafting table and runs
`makeGoldHelmet` up to three times, as turns, and passes when the bot ends at y -24 or above with
gold mined. On the code before, one run branch-mined 16 blocks east at y -55, climbed to y -16 out
of sight of the ores in its second call, walked back down toward the portal in its third and ended
at y -41 with no gold; the other climbed in its second call and had one ore mined and in the
furnace when it ended (2 runs). On the new code each climbed in its first call and mined two ores,
in 57 to 58 s (3 runs of 3).

```bash
npm run test:gold-deep
```

A milestone set aside and never done (the bow
with no chickens or spiders about) does not count as lost, and one being made again that can be set
aside is given up after its turns without progress, as the first time, until the next death (unit
tests). Two 12-turn stage runs from the blaze rods, with string and logs but no bow, showed both: a
bot set down on a snowy hill made the bow again in its first turn and 8 flint in three more, then,
with no chickens about for feathers, took 32 snowballs and went on to the blaze rods at turn 6; one
set down in the sea, with nowhere to put a crafting table, gave the bow up at turn 8 ("no chickens
or spiders found") and went on to the blaze rods (its sea swim is fixed: see `explore`).

```bash
npm run test:integration -- --runs 2 --day --spread 300 --at=-5000,6200 --from blaze_rods --until blaze_rods --max-turns 14 --give "stone_pickaxe, iron_sword, shield, iron_chestplate, iron_leggings, iron_boots, bow, arrow 64, cooked_beef 24, oak_log 32, crafting_table, cobblestone 32, torch 16"
```

Before going back into the End after a death there, the water bucket and a bow with 8 or more arrows
(or 8 snowballs) must hold again too (`keepAgainAt`): water at the feet keeps endermen off there (see
the enderman-water reflex) and breaks falls, and the arrows are for the crystals still standing. A
late-chain test bot that died up its tower by a cage (see the cage-tower check) made its pickaxe,
sword, food, chestplate and shield again, went back through its stronghold's portal with no bucket and
a bow it made from string it had, with a few arrows, and two endermen took it from 20 health to 1 in
5 s on the island; it died there again (unit test only; not yet in a live run).

In the Nether only the arrows are fetched back through the portal (`keepInNether`): with fewer left
than one more blaze takes (four arrows, or seven snowballs), the bow is made again from there, which
walks the bot back to its portal and through, and over there it makes arrows as before. Recording
75's bot went back to the fortress with 8 arrows (99:25), killed one blaze with 3 of them (it dropped
no rod), had 2 left at 115:31 and none at 117:04, and went on among blazes and wither skeletons with
its sword. It is given up as in the Overworld, after its turns without progress (its turns in the
Overworld count afresh), and not taken up while given up or set aside (unit tests). A plan that a
reflex broke into is no longer carried on once the bot has gone through a portal: a check bot sent
back for arrows was walked into its portal by the plan just as a reflex broke in, and the same plan,
carried on in the Overworld, took it straight back through. In a live check after that fix (the
command below: set down in the Nether with a bow, 2 arrows and a lit portal 3 blocks off), the bot
went back through the portal in its first turn, broke gravel for 8 flint, climbed out of a cave,
made 24 arrows from 9 chickens, and was back in the Nether at its seventh turn, 3.5 minutes in,
searching for a fortress with 26 arrows. Set down at the other end of the same command's spread
(`--at=-2200,3000`), a second run went back through in its first turn, broke gravel for 8 flint, made
24 arrows from 6 chickens, killed a creeper on the way back, and was through the portal again at its
seventh turn, under 5 minutes in, with 30 arrows. The code before, from the first run's start,
searched on for a fortress with its 2 arrows for all 12 turns and never went back through (fixed:
old 0 of 1, new 2 of 2).

```bash
npm run test:integration -- --runs 1 --nether --spread 40 --at=1800,2600 --from blaze_rods --until blaze_rods --max-turns 12 --give "bow, arrow 2, iron_sword, shield, golden_helmet, iron_chestplate, iron_leggings, iron_boots, diamond_pickaxe, cooked_beef 32, cobblestone 64, netherrack 64, oak_log 16, crafting_table, stick 8" --then "execute at @s run fill ~-2 ~-1 ~-3 ~5 ~4 ~4 minecraft:netherrack hollow; execute at @s run fill ~3 ~-1 ~-1 ~3 ~3 ~2 minecraft:obsidian; execute at @s run fill ~3 ~ ~ ~3 ~2 ~1 minecraft:nether_portal[axis=z]"
```

It also learns where not to go back to. Running from three or more mobs at once, or dying to mobs
twice within 30 blocks, marks the place as dangerous for 15 minutes (`src/bot/danger.ts`). Until the
bot has a sword or axe better than wood and two pieces of armour, the pathfinder pays extra for
every step inside it, mining picks blocks elsewhere, `explore` heads another way, `recoverItems`
leaves items that lie there, and the planner sees a "Dangerous places" line. A death that lost only
common blocks (dirt, cobblestone, seeds) doesn't send it back either.

Dropped items despawn after 5 minutes, but they age only while their chunk ticks: within a player's
simulation distance (10 chunks by default) in their own dimension. The bot counts their age that way
(`src/bot/deathSpot.ts`, brought up to date on every reflex tick), so gear dropped in the Nether keeps
while the bot is in the Overworld. The prompt has an "Items you dropped when you died" section saying
where they are and how long is left, `recoverItems()` goes through a nether portal within 32 blocks
when they are on its other side, and the scripted planner walks to the remembered portal for them,
after the night rules (the items' clock has stopped, so there is no hurry). Recording 40 burned to
death in the Nether with its diamond pickaxe, iron pickaxe, iron chestplate, shield, water bucket and
flint and steel, respawned in the Overworld at night, waited the night out, called them despawned
7 minutes later ("Too late") and made a new stone pickaxe. Its first turn after that death was also
planned a second after it, before the death note came (it died while the loop waited for calm), so it
dug in for the night without being told where its gear lay; the loop now waits for the respawn and
the note again when the bot dies during that wait. The walk to the portal waits for a pickaxe when the portal is
more than 16 blocks below the bot and not in sight: recording 49 came back to life with nothing,
about 130 blocks over its portal at y -54 at the foot of its mine, waited out the night and dug
toward it by hand, travelTo reporting "Travelled 0 blocks" in 7 of the next 11 turns, until a
skeleton shot it in a cave at y 30. Now it makes a pickaxe first, as a player would. Going back
into the Nether for them also waits for a sword or axe, and food to heal on: recording
55 came back to life with nothing, was poisoned down to 3 health by a witch, walked to its portal and
went through at 3 health with no sword or food, and was sent straight back for food. The items'
clock stands still while the bot is away, so getting ready first costs nothing. Recording 86's bot
went back through at 18 health with no food (16 health was enough then), got its gear back among the
blazes and wither skeletons that had killed it, and was at 6 health with nothing to eat, 487 blocks
from its portal (fixed: food to heal on, 8 hunger points or more, at any health, as the death note
now says; unit test in `world.test.ts`, which fails on the code before; not yet in a live run). Side
run 13's bot went back through twice for its gear at 20 health, with an apple and then nothing to
eat, no armour and a stone sword, and died by the fortress both times, 4 minutes and 44 seconds after
going through (burned by blazes, then a wither skeleton); the rule now holds both trips back for food. For the same reason,
in the Nether at 10 health or less with nothing to eat and food under 18 (so no healing), and a portal
known on that side, it goes back for food before the items, unless going back to the portal failed
twice in the last 6 actions: recording 75's bot, at 5 health, food 16 and nothing to eat, walked on
toward the spot where a blaze had killed it, and a blaze killed it again 8 blocks from it (155:18).
Checked by a unit test; not yet in a live run.

Mob spawners come first. Before each turn in the Overworld, a spawner in plain sight within 20 blocks (a dungeon's
zombie or skeleton cage, a mineshaft's cave spider one, a stronghold's silverfish one) takes the
turn, whatever the plan was: with a pickaxe, 12 health or more and three hostile mobs or fewer within
10 blocks (and, for a skeleton cage or one whose mob the server doesn't say, a chestplate on or a
shield), `breakSpawner()` walks up to it and breaks it (1.9 s with a stone pickaxe), as a player
does; otherwise `leaveSpawner()` marks 24 blocks round it to keep away from for 15 minutes, geared or
not, and walks 40 blocks off (down a mine, it tunnels 28 blocks off at its own level instead). Each is tried twice per spawner in 10 minutes
(`src/skills/spawners.ts`; the cage's mob is read from the block's data). Recording 37 mined and
hunted beside a cave spider spawner for two and a half minutes, killed ten cave spiders in four
fights, and was then killed by seven at once. Side run 2's bot, back from a death with nothing on, went
for a skeleton spawner 20 blocks off at full health with a stone sword, and its skeletons shot it down
to 0.5 health; a player with no armour keeps away from one (`test/unit/spawner-choice.test.ts`).
A spawner turn that a reflex breaks into (a mob from the cage, most often) is not counted as a try,
four times at most per spawner: recording 85's bot, 5 blocks from a zombie spawner 14 blocks from its
portal deep in a mine at 200:40, had both of its breaks cut short by zombies from the cage, killed
them losing 1 health, and was then sent away from the spawner, 2 blocks off at full health, "could
not break it": twice, climbing 33 and then 53 blocks back up, between walks back down to its portal
past it (fixed: unit test; not yet in a live run).

A spawner counts only in plain sight: `bot.findBlocks` finds one through rock, as no player can, so
only one with a face open toward the bot's eyes and nothing solid on the line between is taken up.
And down a mine (under rock, below y 40) the bot keeps away by tunnelling off at its own level, as a
player who comes on a dungeon while mining mines on somewhere else: on a diamond bench run (spot 4)
keeping away from a zombie spawner took the bot from y −12 up to y 48 and, two turns later, from
y −6 up to y 43, a whole call each, before it dug back down (fixed: since the code of 17 December
03:42; scenario `spawner --rock`, old 0 of 2, new 3 of 3; not yet in a live run).
That spawner's zone is kept away from even with a sword and armour, as a warden's ground is, but
gear dropped in it is not lost for good. Recording 85's bot was slain there by its zombies at 206:16
with its iron sword, iron chestplate and boots, shield, gold helmet and bow on it. The death marked
the place again and the zone's reason became the death's, so the death note read "A warden is there
(slain by Zombie): no gear stands up to it", and the items were given up (fixed: a keep-away zone
keeps its own reason, and things dropped in a spawner's zone are fetched once the bot has a sword and
two pieces of armour, as from any dangerous place; unit test, which fails on the code before; not yet
in a live run).

Dying among a crowd marks the place too. Side run 17's bot, branch-mining at y −54 with an iron sword,
a shield, an iron chestplate and boots, was come on by zombies from a dungeon's cage it never saw; two
of them took it from 19 health to 6 in 8 s, and it ran into dead ends and died among four. Back at its
bed 80 blocks off with nothing on, its next turn (iron for leggings and boots) took it back to its
mine, and it was dead again 39 s later among four zombies, 14 blocks from the first spot. Flee marks a
place only when a run starts from three or more, and that one started from two. Now a death with
hostile mobs coming to a load of three or more within 6 blocks of it (a blaze or a wither skeleton
counts two) marks the place ("died among 4 zombies"), so the items there are left, and ore there is
mined last, until the bot has a sword and two pieces of armour, as from any dangerous place (fixed:
since the code of 17 December 09:45; unit test; not yet in a live run).

That death also showed a pathfinder freeze, now fixed: after it places a bridging block,
mineflayer-pathfinder walks back to the middle of the block it stands on before anything else, and
nothing clears that spot. A bot that dies or is knocked away before it gets back never has another
plan made (recording 37's stood at the spawn for 10 minutes, every walk saying "no plan yet"). The
step to the edge and back is off (`LOSWhenPlacingBlocks`); the vanilla server needs neither.

### Skills for the later milestones

`useItemOn(item, pos)` uses an item on a block, which covers flint and steel on a portal frame, an
eye of ender in an end portal frame, a bucket on a source block, and seeds or bone meal; it reports
what the block is afterwards. `fillBucket(liquid)` finds a source block and fills a bucket: from
where it stands when the water is in arm's reach, else it walks there, 15 seconds a walk. A walk
that runs out of time still gaining ground (4 blocks or more nearer) goes on, up to four walks while
the action has time left; out of time, it says it is on its way, and the water is not passed over.
Recording 73's bot, on a mountainside with the nearest water 30 to 60 blocks off and down in the
rock, ran out of time on its way each walk, passed that water over, explored, and set off for other
water: 28 turns and 10 minutes for one bucket. In recording 74, the first live run with the walk-on,
two walks to water down in the rock went on while they gained ground and still ran out of the turn's
time 20 and 7 blocks from the water, one gave up after 15 s of digging stone, and the bucket was
filled on the fourth walk: 11 LLM calls and 8 minutes in all. The far-bucket check (see Testing): old
code 0 of 2, new 3 of 3. A walk whose way the pathfinder cannot plan in its 10 s ("Took to long to decide path to
goal!", the search's own error and not one of the skills') goes on in short walks along the straight
line to the water, 8 blocks at a time while each gains 2 blocks or more, and the water is not passed
over. Recording 85's bot, on the surface at y 94 to 103 with the nearest water about 40 blocks off
and 36 to 42 down in caves, had eight walks in four calls end so from 23:42 to 25:48, each passing
that water over, and explored on once between; its next call filled the bucket, at 26:17 (fixed: the
short walks; scenario `water-deep` at recording 85's spot, old 0 of 2, new 2 of 2). It picks the water that is cheapest to get to, not the nearest in a straight line: each block of
height to go down counts as 2.5 blocks of walking and each to climb as 1.5, so a pond 25 blocks off
comes before cave water 18 blocks under its feet (run 14 dug down to y 2 after an aquifer). Water it
could not get to (up a cliff, behind a wall) is passed over for 10 minutes, so the next try goes to
other water instead of the same cliff. It aims the bucket only along a clear line to the water, as
the server's ray for an empty bucket stops at the first block, and walks to a spot that has one, or
digs a way to the water's side. Water with air over it comes first, then water with air beside it:
inside a covered pocket nothing sees it. Recording 40's bot, in its mine beside an aquifer under a
rock ceiling, scooped at four sources through the rock ("nothing happened" each time), turn after
turn.
`throwEnderEye()` throws an eye, follows it, and reports the direction it flew, whether it dropped or
broke, and, from two throws at different spots, an estimate of where the stronghold is. An eye that
drops is picked up again: the walk goes to where it comes to rest, the first block with a top under
it, and not to where it was first seen, a few blocks up in the air where the eye hung. A walk to that
spot in the air finds no way there: in the stronghold runs of 15 December, 6 of the 8 eyes that
dropped were left lying so, the walk giving up ("Took to long to decide path to goal!", or out of
time after hundreds of plans) (fixed: walk to the resting place; eye-pickup check old 0 of 2, 2 of
the 6 eyes that dropped picked up, the rest "No path to the goal!"; new 3 of 3, 8 of 8). An eye still
floating on water after that walk it swims out to at the surface, looking at it and holding forward
and jump (not yet checked: in a stronghold run an eye that came down on a frozen lake was left there,
the walk "Stopped walking: the route went down under water", and no check has lost one so). One that
sank it waits for over it, head up, while it keeps moving: an eye drops from a few blocks up, goes
down to the bottom of a deep sea and floats up again at about half a block a second. Both late-chain
bots of 16 December threw their first eye from the sea they came in on, swam out over it, 9 to 11
blocks down, and left it there after 4 s with no headway, one eye short of their 12 from then on
(fixed: wait over it while it moves; scenario `eye-pickup --deep`, old 0 of 2 runs, 0 of 4 eyes that
dropped picked up; new 3 of 3 runs, 8 of 8 eyes; in the next late chain the first eye sank 11 blocks
and the bot picked it up as it came up). An eye counts as picked up only when the bag has one more:
in another late chain the first eye went from where it lay in the sea without coming into the bag,
with two dolphins 10 to 14 blocks off, and the throw said it was picked up. A dolphin takes an item
lying in water within 8 blocks of it and tosses it on a while later; the walk now follows an eye from
one mob to the next, four times at most, and if it is lost says what took it (fixed: scenario
`eye-pickup --deep --dolphins 4`, old 1 of 5 eyes that dropped picked up in 2 runs, each of the 4 lost
said to be picked up; new 2 of 4 in 2 runs, each lost one said to be taken by a dolphin; no run passed
on either). `findStronghold()` swims the same way for an
eye lying in water within 24 blocks before it walks on (not yet checked on its own).
`sleepInBed()` finds or places a bed and sleeps in it (the game allows that only at night, with no
monsters close), and picks a bed it put down up again in the morning to carry on. A bed is two
blocks long and its head goes the way the player faces, so it looks for a dry spot with room for
both halves and places the bed from behind its foot; placed from the side it can point into a wall,
and the server refuses it. Long run 4 lost 18 turns to that in a flooded cave. With no such spot
within 4 blocks it walks to one up to 12 blocks off. No spot is within 2 blocks of a nether portal:
a bed dug up there in the morning drops as an item, and an item that touches a portal goes through
it. Recording 83's bot, out of its portal at y −54 at night, set its bed down a block from the
portal, slept, broke the bed in the morning with 6 slots free in its bag and did not get it back;
the log does not show where the bed went, and the portal is the likely way. Its first night by the
portal, 32 minutes before, had gone the same way 2 blocks from it, and that bed was picked up only
on its walk into the portal 85 s later (fixed: no bed spot, and no bed room dug, within 2 blocks of
a portal; unit test; not yet in a live run). A bed not got back is now logged with where it lies, if
it lies within 16 blocks. With a full bag it makes room before it breaks the bed, as other pick-ups
do: recording 85's bot, its bag full after a night at y −56, broke its bed at 62:54 and left it lying
0.4 blocks from its feet (fixed: room first; scenario `bed-nook --full`, old 0 of 2, new 3 of 3).
Once there is a bed (the `bed` milestone: wool from three sheep of one
colour), the scripted plan sleeps as soon as night falls in the Overworld (but not for three turns
after the bed could not be placed: it works on and tries again somewhere else), and the prompt tells
the model to do the same: a night skipped is a night not fought through in the dark.

Going deeper and on to the Nether (`src/skills/progression.ts`, `src/skills/nether.ts`):

| Skill | What it does |
| --- | --- |
| `digDown(targetY)` | Digs down to a level (default -50, the diamond level): straight down where the next blocks are safe, otherwise a staircase step, never into lava, water or a drop of more than 2. Walks to dry land first if it stands in water or on the ice of a frozen lake (a bot on one sidestepped across the ice for 25 turns, every way down ending in "water below"; dry land now includes grass under snow or plants, which it used to pass over), works its way sideways over a cave rather than drop in, and puts a torch down every 6 levels. A stalactite (pointed dripstone) is not ground to it: one hanging under the block it was about to dig read as the cave's floor, and in recording 42 the stairs broke into a cave 24 blocks deep; the stalactite fell after the bot and killed it a second after its water bucket broke the fall. The pathfinder's dig-down move has the same rule. In the stalactite check (a cave 22 deep, a stalactite under the shaft) the old code fell in and died; the new one tunnelled 8 blocks past the cave and dug down beside it to the level asked, the stalactite untouched. On side run 16's ground (17 December) the stairs came down onto a dripstone block over a cave, the next step's floor gravel over the cave; the gravel fell in, and the pathfinder, looking for a way on, planned a step aside and a drop back onto the stalactite under the bot, breaking the dripstone block between. It cut the step (the bot stood nearer the drop's end than the step's), so the bot dug out its own floor and fell 14 blocks with the stalactite. Now loose sand or gravel with nothing firm under it is no floor: the stairs and tunnels stop before it and wait for falling blocks to land. And the pathfinder takes no drop of any kind onto pointed dripstone, which adds 2 blocks to a fall and doubles it (with the gravel fix alone, 2 bots of 3 dropped 2 blocks onto a stalagmite lower down and lost 6 health) (fixed: since the code of 17 December 06:19; scenario `stalactite --side16`, on Peaceful, old 0 of 2, both fell 14 blocks and died (0 of 4 on Easy too), new 3 of 3, no health lost; unit test `no drop onto a stalactite from beside it`; not yet in a live run). With water on every side of the way down (stairs through a frozen sea's ice, or into a flooded cave), or after a tunnel on that went nowhere a turn or two before, the plan is to climb out and dig down somewhere else (`explore('random', 48)`), not a tunnel of 6 blocks "on to solid rock": the ore bench's first iron spot (17 December), on a frozen sea, went down through the ice into packed ice with the sea all round, and spent all 12 turns of its run on the dig down, the tunnel, which went 0 blocks, and the dig down again (fixed: since the code of 17 December 05:14; unit test `water-pocket`, which fails on the planner before; on the bench's spot, old 0 of 2, each 12 turns in under a minute, new 1 of 3). A side counts as water when its cell is water itself, or the step has water below it, not only with water beside it: side run 16's bot (on the code before that fix), dug down to y 55 with water all round, spent 15 minutes (06:30 to 06:45) and about 700 turns on the dig down, the tunnel, which went 0 blocks, and iron it could not reach, until a skeleton's fight moved it. 232 of its 235 failed ways down had water beside all four sides, so the rule of 05:14 would have sent it off at its second; the other 3, its first among them, had one or two sides "water at" or "water below", and now count as water on every side too (fixed: since the code of 17 December 07:15; unit test `water on every side counts "water at" and "water below" sides too`; not yet in a live run). In the other two, the bot climbed out onto the sea, and the next dig down walked back to dry ground on the island, over the same pocket, and dug into the water again. digDown now notes where a way down was flooded (water on three sides of the stairs or more, or a flooded cave broken into) and starts the next one on dry ground 16 blocks or more from it; with none in 48 blocks, the plan is to go further off (fixed: since the code of 17 December 06:23; unit tests `dryGround: kept away from a way down found flooded` and `no dry ground but by a way down found flooded`; on the bench's spot, old 0 of 1, new 1 of 3). The code before dug down into the same flooded pocket three times in its 12 turns; the new code never went back to it. Two of its three runs still ran out of turns on the frozen sea, finding no dry ground within 48 blocks after each explore; the third dug down 46 blocks off, met flooded ways there too (at y 55 and y 43), tunnelled 23 blocks on from them at y 43, dug down from there to y 16 and made the iron pickaxe in 9 turns. |
| `climbUp(y)` | The way back up out of a mine (default y 64, or open sky), as a player leaves one: straight up through solid rock, digging the block overhead and putting a block (cobblestone, cobbled deepslate, the rock it digs gives them back; with none to build with, gravel or sand, which stays put on the block under it) under its feet at the top of each jump; only where every side of the block overhead is solid, nothing that falls is over it, and no lava or water is next to it. One block dug a step where a staircase digs three: through 30 of deepslate with a diamond pickaxe 38 s (77 s by the staircase), through 20 with a stone one 44 s (83 s), in the climb check. Through caves, round sand and gravel, and for the last 4 blocks (to walk out at the top), and with nothing to stand on (bare hands dig stone for nothing): a staircase, a block put down where a step is missing, turning where lava, water or gravel is in the way. With sand or gravel over its own head (every step up would dig out the block under it) it tunnels 3 blocks aside, the same way while the tunnel goes, and climbs from there: recording 24 threw "no safe way up" every way under a gravel bed for 850 turns. With water every way up (a lake or an aquifer over the mine) and still none after the tunnels aside, it digs up into the water, where at most 4 blocks of rock part them, the water is at most 16 deep with air over it and no lava by the way, and swims to the top holding jump, as a player does; only with 15 or more of its 20 air: recording 40's bot, climbing out of its mine for a bow, found water every way up at y 16 and then at y 55, and set the bow aside. Open sky means sky light and nothing solid overhead too: the light the bot is sent can be stale. The stand-in uses it when there is nothing to burn or cut underground. When the pathfinder's step up does not take, with room over the next block and the bot still at the bottom, it jumps onto it as a player does: faces it, holds forward and jump until it lands (`hopOnto`). Recording 25's bot respawned with nothing, dug itself a block down while walking, and stood in that hole for 13 minutes: walks "moved 0 blocks" and a jump by hand got it out. The likely cause was the slow plans through rock (see walking above), not fully confirmed. Checked against the server from 5 deep and 1 deep with bare hands (`npm run test:climb-bare`, with `--hop` for the jump alone), and after a death while digging down (`npm run test:respawn-walk`): out, and 12 blocks on. It stops, and says to call it again, when the time left in the action is short of 6 s plus the next block's dig with the best tool carried (the game's own estimate; 4 s plus the step's blocks on the staircase), rather than when it is short of 6 s alone. By hand, deepslate is 15 s a block and cobbled deepslate 17.5. Side run 12's bot climbed 4 blocks a minute that way out of its hole over its portal, started a fifth with about 10 s left, and was stopped at the minute ("Action timed out"), so its report of how far it had got was lost. In the hand-dig check on the code before, it climbed 3 blocks of deepslate with bare hands, started a fourth with about 14 s left, and was stopped at 60 s (1 run). Now it returned at 46 s, 3 blocks up, saying to call again (2 of 2 runs). With that change the climb checks still pass: bare-handed from 5 deep and 1 deep, through 5 of deepslate with a diamond pickaxe, and the walk after a death mid-dig (one run each). In an open cave with nothing to build with, on a bump with the floor a block lower all round, it had no step any way and nothing to bridge the drop with: side run 17's bot, 50 blocks down with no gear, gave up its climb there every time and tunnelled on instead, a step every 45 s. Now, with no step any way and no block to put down, it walks to a spot by the cave's wall, within 8 blocks, that has a step it can dig up into (the highest such spot first, then the one with the fewest blocks to dig, then the nearest; never one it has stood on in this climb), and climbs from there (fixed: since the code of 17 December 13:00; check `climb-bare --cave --depth 3`, old 0 of 2 (it gave up at once, still at y 180), new 3 of 3 (walked 3 blocks to the wall and climbed the 3 of stone in 48 s); not yet in a live run). |
| `tunnel(direction, length)` | A 1x2 tunnel, bridging small gaps and water level with its floor (a hole in the ice) with a block, with torches, stopping at lava, water beside it or deep drops. A step that does not take ends the tunnel with how far it got, rather than an error that hides it. It steps straight into each block it has cleared, as a player walks on down a tunnel, rather than work out a path for every block (the pathfinder only when a step does not get there in 1.5 s), waits after a dig only when sand or gravel was above, and then until it has come down (up to 1.5 s), digging what lands before it steps in under it, as a player digs a column of gravel out; it waited a fixed 0.12 s before, with the gravel still on its way down, and stepped in under it: recording 68's bot, digging to lava at y -53 for obsidian, was buried 8 times in 92 s, and 6 of its turns were cut short by the unbury reflex. In the tunnel-gravel test (`test/integration/tunnel-gravel.ts`: `digTowards` to a spot 12 blocks east, or 12 east and 4 down, through gravel 5 blocks across and 9 high set in stone, with no reflexes running), the code before had its head in the gravel at each of the 5 gravel steps, in every run, and the new code never did. It is slower, for the gravel it digs out: with a stone pickaxe only, 38 s across and 65 s down (2 runs each) to the code before's 17 and 19 s; with a stone shovel as well, as the game's bot has by then, 21 s across (one run) and 39 s down (2 runs) to 11 and 13 s. It puts no torches up in the Nether, whose mobs come whatever the light. Lava beside its next cells gets a block put into it first (up to 6 cells within reach, never the bot's own), as a player stops it before digging on: recording 53's bot, on its way back to its portal for food, set off for it 78 times in 22 minutes and each time stopped at once, "lava next to" the first cell of its tunnel. In a test tunnel 8 blocks north through netherrack with 5 lava sources beside its cells, the code before stopped at once (0 blocks, "lava next to"); the new code went all 8 without being hurt (one run each). From the same spot in fresh Nether ground on two copies of the world, the same 162 blocks south through basalt and netherrack took the code before three `findFortress` calls (162 s) and the new code under two (about 90 s); in all, its first three calls went 331 blocks to the old code's 162. Each found a fortress, the new one in its fifth call and the old one in its sixth, with no deaths. An open cell on its way (a cave it comes out into) is checked as well, and so are the bot's own two cells: with lava in one, beside it or over it, the tunnel puts a block in the lava first, or stops. Side run 6's bot tunnelled south out into an open pocket by a Nether lava pool, putting blocks in the lava beside each block it dug but not beside the open cells, and the lava ran in along the floor round it; it died there. In a test tunnel that comes out into an open cell with flowing lava in the cell beside it, the new code put a block in that lava and went on all 8 blocks, and the code before walked on past it with the lava left there (2 runs each, neither hurt: Overworld lava runs 3 blocks and had stopped there; Nether lava runs 7). Lava that is falling (a lavafall: the game marks such lava level 8 or more) gets no block, and the tunnel stops short of it for the caller to turn: a block in a fall only moves where it spreads. A blaze bench bot, its fortress search walking south over an open netherrack floor in the Nether, came to a lavafall right on its line that ran on down a hole in the floor; its tunnel steps put blocks into the fall, the lava spread over them and round the bot, and it burned to death (fixed: `plugLava` leaves a fall alone; scenario `tunnel-lavafall`, old 0 of 2, both dead in the lava, new 3 of 3, never touched; not yet in a live run). Nor does it dig on toward lava it has got out of in the last 10 minutes (lava the bot stood in, or that ran at it and could not be stopped, within 2 blocks across of the next cell and from a block under it to three over it; `burnAhead`): it stops, and the caller turns. Bench run 3's bot, tunnelling west at y 78 in the Nether, had lava run in on it through the roof and got out; its next two turns tunnelled west into the same lava, still on fire, and the third time it died. In the lava-return test (`test/integration/lava-return.ts`: a tunnel through netherrack with lava at its end, remembered as the lava reflex does and then gone, the bot 2 blocks from it, then `findFortress('west')`), the code before tunnelled 47 blocks on west through where the lava had been; the new code turned north and went 48 blocks that way (one run each). A plant in a cell it puts a block into (weeping or twisting vines, a flower, a sapling, a mushroom or a crimson or warped fungus) it breaks first, as a player knocks it out of the way; this is in `placeAt`, so it holds wherever a block is put down, but not for a torch, redstone or a tripwire. Recording 72's bot, at 8 health in the Nether on its way back to its portal through the rock, set off 8 times in 3 s (4 turns, at 218:45) on a tunnel whose next floor cell held a crimson fungus, and 9 times in 3 s (4 turns, at 221:07) on one whose next floor cell held weeping vines hanging from a ledge; each leg stopped at once ("occupied by crimson_fungus", "occupied by weeping_vines_plant") until a "move on" turn walked it 32, then 34 blocks south and its next walks got on; its Nether search legs had stopped the same way at weeping vines three times from 52:07 to 52:39 and at a crimson fungus once at 73:59 (fixed: the plant is broken before the block goes in; tunnel-vines old 0 of 2, new 3 of 3). In the Nether with a blaze within 32 blocks or a ghast within 64, seen or not, it rails its bridge as it goes, as a player walls a bridge's sides in sight of blazes: a block at foot level on each side of the cell it stands in and of the next that is open over a drop (nothing at foot or head level there and nothing in the 5 blocks under it), on a block put first beside the floor where there is nothing to put it against. A fireball's knock-back then stops at the rail instead of throwing the bot into the lava, and the perch walls (see hide) have no open side to go up for. It keeps 16 blocks back from the rails, for walls. In the `sea-stop` check's built lava sea with a blaze over it and no bow, the code before walled in on its bridge 4 times in its 6 calls and got 6 or 7 blocks on, in every run (fixed: the rails, and no fight with a blaze it cannot reach, see the Nether below; scenario `sea-stop --blaze still`, old 0 of 3, new 3 of 3; `--blaze live`, old 0 of 3, new 3 of 3; on recording 76's terrain, not yet run). |
| `getDiamonds(n)` | Digs down to diamond level and mines diamond ore, tunnelling on when none is in sight. In sight as `inSight` has it (until the code of 17 December 01:40 any diamond ore within 40 blocks, through the rock); its tunnels stop when ore shows in the walls within 10 blocks (until then, any within 6 blocks through the rock). |
| `makeObsidian(n)` | Casts obsidian the way players do with two buckets: fills one with lava from a lake shore, pours it into a one-block cup dug into a wall, pours water on it, takes the water back and mines the obsidian. Lava more than 4 blocks down it digs to, as a player does: straight down while that is safe, then across, stopping short of the lava, and walks only the last few blocks. A walk to lava that times out is finished the same way. The pathfinder's own error for a search that runs out of time ("Took to long to decide path to goal!", which is not one of the skills' errors) now counts as such a walk too. Recording 85's bot, at y −54 with lava 20 to 50 blocks off across the deepslate, had four calls in a row end in it from 42:34 to 48:19: each gave up on the lava, and each next turn tunnelled on, 13 blocks west and then 32 blocks south three times, until it filled the bucket at 53:10 (fixed: it digs towards that lava and says to call again; scenario `lava-far` at recording 85's spot, old 0 of 2, new 2 of 2). Recording 25 spent 17 minutes here: each walk to lava it could see timed out, and the next turn tunnelled off somewhere else. The same check at its spot showed the pathfinder searching for 35 s without finishing a plan ("700 plans, the last partial, standing"). Getting closer counts as progress, so the next turn goes on from there. With lava fetched and under 20 s left (a cast takes about that, the obsidian alone 9.4 s to mine), it keeps the lava for the next call: recording 40 began a cast with less and ran over the 60 s limit. It fills the bucket only from a spot with a clear line to the lava from anywhere in its cell, not just the middle, and steps to the middle first. Recording 41's bot was left with an empty bucket from three spots in a row diagonal to the lava, each with a solid block on both sides: from the middle the line runs exactly through the corner between them, where the check's sampled points missed both, and the server's line from a bot a little off the middle hit one. It filled the bucket at the first lava it stood straight beside. On copies of its ground, starting where it stood, the code before filled the bucket in 2 of 3 tries with 8 empty tries on the way, twice; now 3 of 3 with none, twice (once on a fresh copy, once after the code before had dug about in it). It pours the lava only after it has come to rest in the middle of its stand, and along a line it has checked lands in the mould and nowhere else, traced from its eye standing and crouched. Recording 50 lost 11 health here: the frames show it coming back down onto its stand as it poured, and the saved world has obsidian on the stand itself, so the lava went in at its own feet and the water it put out the fire with made obsidian of it. A look worked out from an eye 0.9 above the ground, with the line traced from where the eye is once it lands, ends on the stand's floor (a unit test); from the middle of the stand at rest it ends in the mould. A scenario that drops the bot into its stand from above (`npm run test:obsidian-cast`) did not bring the bad pour back on the server: 6 of 6 runs cast 3 obsidian without ever standing in lava, for this code and for the code before, with the bot dropping into the stand on all 36 casts, because the walk lands before the pour. Recording 61 left two of its casts in the ground: the bucket did not take the water back (the log does not say why), the dig then held back for "water next to" the obsidian, and each time the water bucket stayed behind with it, so the next cast first had to find water again (7 minutes). Now it tries for the water up to four times, at each source within reach, the notch first, from its stand if the water pushed it off; the obsidian is dug with the water still on it if the water stays (it runs into the cup and out towards the bot, and nothing else), and the next cast goes in a dry mould. `npm run test:obsidian-cast` passed twice with this. Recording 63's bot, at a lava lake at y −55, filled its bucket from a source at the lake's edge and then took the cell it had just emptied for its stand: it dropped two blocks into it, the lake ran back in, and it died there at 48:11 with its diamond pickaxe and the rest of its gear. No stand now has a lava source straight beside its feet or its head, or lava over it, and no walk ends in such a cell (see the pathfinder below); in the lava-mould check the code before walked into the lake again and the new code cast its obsidian. |
| `makeFlintAndSteel()` | Breaks gravel (placing its own and breaking it again) until flint drops, then crafts the flint and steel. Not where a body stands (the bot's own reaches into the next cell when it is off-centre); a spot where the server refuses the block anyway is left for a minute and another tried: recording 25, beside its new portal, failed three turns in a row on one such spot, a second each (the same in `makeArrows`). |
| `buildNetherPortal()` | Builds the 4x5 frame two blocks ahead (trying the four directions for room), corners from any block, and lights it. |
| `enterPortal()` | Steps into the portal's bottom row (the nearest block of it) and waits for the other side. Standing in a portal already (it has just come out of it), it steps out for a second first and then back in: the game takes a player again only once it has left the portal, and recording 55's bot, back through its portal for food, called for the Nether from where it came out and waited 15 s in it three turns running. The portal-back check (`test/integration/portal-back.ts`) goes through a portal at x/z 6200 and calls `enterPortal()` again from the arrival portal: on the code before it waited 15 s and failed; now it stepped out and was back in the Overworld in 8.4 s. From further off than reach it walks to a doorway beside the portal before digging it open: the same bot, 12 blocks up a staircase from its portal, failed every doorway as out of reach. The step in from a doorway is blind (no pathfinder), so it is taken only from the doorway or beside it; and with the portal off across a drop, where the walk builds no bridge, it goes over to it on a bridge of its own first (`approach`). Recording 62's bot, back for food 24 blocks from its portal across a 10-block drop, found no way there, held the key down from where it stood, walked off the edge into lava and died. In the portal-gap test (`test/integration/portal-gap.ts`: in the Nether, a lit portal 14 blocks off across a gap 8 wide and 10 deep, 64 netherrack carried), the code before was not through after 32 s in 2 of 2 runs, still crossing the gap a block at a time (it did not fall here); the new code bridged over and went through in 29.5 and 20.9 s, and in 23.0 s with the portal side on, losing no health. A portal 4 or more above with lava over the bot's head is got out from under first, as `travelTo` does (`outFromUnderLava`): recording 64's bot, 13 under its portal with the lava sea between, failed every try to get into it for 11 minutes ("did not get to it"). In the under-lava test with a lit portal on the place (`--portal`), the code before failed in the same words in all 4 calls (219 s, still at y 20); the new code went through in one call of 28 s, and of 22 s in a second run. A doorway with no floor gets a block put in first, as a player fills a gap before stepping across it; with no block to put in, it tries the next doorway. Side run 12's bot, back for food, came to its portal in the basalt deltas by a doorway open two blocks down to lava, walked at the portal blind and hung crouched at the edge of the hole until its turn ran out; the stop then put it over the hole and it burned to death two blocks from the portal (see the portal-hole check). Where the way over to the portal crosses open lava, that walk (and it alone: every other tunnel still stops at "lava ahead") lays its bridge out over the lava (`overLava` in `tunnel`), but only with no blaze within 32 blocks and no ghast within 64, as a fireball's knock-back off a bridge one block wide is a fall into the lava, and at 10 health or more (`lavaBridgeOk`, asked again before each block); the edge guard holds the bot crouched at the bridge's sides as on any edge over lava. Recording 71's bot, back for food, came out on a spit of land in a lava sea 16 blocks from its portal, the lava two blocks under the floor between, and spent three turns there, each ending "no time left": every leg toward the portal stopped at "lava ahead". In the portal-lava check (see Testing), the code before was not through in 3 of 3 runs (one call of 52 s twice, two calls of 104 s once); the new code went through in one call in 9 of 9 runs, in 25.5 to 33.5 s, with 5 to 12 netherrack and no health lost (the last 3, with time in lava counted, spent none in it), and with a ghast held still 18 blocks off it laid no bridge and was not through in 2 of 2 runs, as on the code before. |
| `findFortress(direction)` | In the Nether: keeps to one direction, walking where it can and tunnelling where it can't, turning when lava blocks the way, until fortress bricks are in sight, then goes there. In sight means as a player sees them (see `inSight` under Base skills): a fortress block with a face open toward the bot and nothing solid between its eyes and that face, within 96 blocks, where the Nether's fog closes in at any view distance. Until the code of 17 December 01:09 it took any fortress block within 128 blocks, through the netherrack: recording 86's bot set off for a fortress "in sight" 103 blocks off, and a search tunnelling through solid rock "saw" fortresses no player could. The landmark the bot saves as "nether fortress" (until then any nether bricks within 32 blocks, through rock, saved once) is now also only bricks in plain sight within 96 blocks, and a fortress seen more than 96 blocks from the one saved takes its place, so the plans go back to the last one seen; the scripted plan's check for being at a fortress uses `inSight` too. Once at a fortress, `killBlazes` still finds its spawners and floors through its walls. Checked by unit tests (`fortressSight`) and four search runs beside the code before (see the fortress sight bench under Testing): the search now sees fewer fortresses, as a player would. It keeps a trail of where it has searched in the last 15 minutes, and where the way on (24 blocks ahead) runs within 12 blocks of it, or it has to turn, it turns into rock it has not searched rather than back along its own tunnel: recording 40's bot went to and fro along one line 190 blocks long for four turns (see the fortress-trail check). It keeps one main bearing across calls, the direction it was given or else the one it first went: each `findFortress()` call starts on it again, a turn off it goes a quarter either way, and it goes back against it only where every other way is blocked, and then for one leg before going across. Recording 73's search went 469 blocks east from the portal, was turned "south, north, west, north, west" round lava in one call, and its next eight calls went on west, some 600 blocks back over the same fortress regions; the fortress it found later was 504 blocks south of the portal. Checked by unit tests only, not yet in a live run. Where every way from where it stands is blocked for its legs (or it has turned 8 times), it walks on as a player picks a way across rough ground rather than give the call up: up to 4 walks a call, each of 16 blocks with the pathfinder (which goes round lava and climbs over rock where a leg's straight line cannot, and bridges no lava), ahead on its bearing and then a quarter either way, and it takes its legs up again from where a walk got it 4 blocks or more. A blaze bench bot (job1254, run 3), at the end of its own bridge 6 blocks over the lava pools of a basalt delta, had its legs south and west stop at once ("lava ahead") and north and east get a block, and its next four calls ended in about a second each, 0 or 1 blocks on, until the planner sent it to explore (fixed: scenario `delta-stall`, see Testing; old 0 of 2, every call after the first 0 blocks, new 3 of 3, 4 to 112 blocks a call). Low on blocks to bridge with (under 32), it first digs netherrack out of the walls and ceiling round about, walking back to rock if there is none in reach; with none at its own height to get to, it digs the floor round its feet (never the block it stands on, only blocks with rock under them and no lava beside or under). Out of blocks with none it can get to (under 24 left and the way on blocked), it walks on foot to the nearest place with rock round it, found by a search over the cells it can stand in, and digs there, once a call: recording 41's bot, on a block 2 over the end of its own 111-block bridge across a soul sand valley, with the rock it could see across the air, called the search 143 times in 7½ minutes and moved 3 blocks at most. On a copy of that world, from that block with no blocks, the code before went 1 block in two calls; the new code walked 108 blocks back along the bridge and dug 20 to 28 blocks in the first call of each of 3 runs, and searched on from there (16 to 61 blocks a call, once more out of blocks and back 49 blocks to rock in 4 more calls). Where that search ends at the edge of the world the bot has loaded (a server sends the chunks round a player only out to its view distance, 8 chunks on these servers) with no rock found, it walks to the furthest cell on that edge and searches again from there, up to four times a call, and a call that runs out of time on the way back goes on back first in the next: a blaze bench bot, out of blocks (the last 16 kept for walls) at the end of its own bridge 200 blocks out across a soul sand valley, found no rock in the 149 cells back to that edge, 148 blocks back, and stood there 15 turns, each search travelling 0 blocks (fixed; scenario `bridge-far`, old 0 of 2, new 4 of 5, the fifth failed only by a fall check since corrected; not yet in a live run). Soul soil now counts as a block to build with and as rock to dig, and 32 are kept: that bot had dug 19 on its way out and dropped them as junk (unit test; not yet in a live run). A leg that would go deeper into a place it has marked to keep away from (piglin brutes, which never leave their bastion; a warden's ground) counts as blocked, and it turns; out of one or past it is fine (a unit test). Every skill now counts and lays the same blocks for bridging: recording 50 ran out on its own 130-block bridge over the lava sea with 8 basalt, which the search counted as blocks (so it never walked back to rock for more) and the tunnel would not lay, and it went to and fro on the bridge for six minutes (from 51:05) before a walk west and north found rock. Walks back to rock put no blocks down (the pathfinder's towers and scaffolding off for them): recording 59's bot, at the end of its bridge over the lava sea with its last 11 netherrack, set off for rock up in the cavern, and the pathfinder spent all 11 on a pillar towards it; on top, one block wide with none, every leg and every explore failed at once, 282 turns in under 4 minutes. Out of blocks up a pillar one block wide, it now digs down it first, a block at a time with a breath on each (dug back to back, the digs got ahead of the server, which put blocks back and lifted the bot up again), each block back in its bag, and tries a dig again when something cuts it short (one run gave up 5 blocks down on "Digging aborted"). After restocking it walks back out along its own bridge, if the bridge's rock end is within 32 blocks and 10 minutes, to go on from there. A walk back that runs out of time within 6 blocks of the rock end of its way, where it then digs 16 blocks or more, counts as having got there, so the way back out is kept; from a pit it dug at the rock it first builds a pillar back up to the way's level; and on the first 10 cells of the way out it may put blocks down where the pathfinder finds no way on foot (fixed: the walk back counted the steps left on its way, and a bot that had walked 214 blocks and stood at the cliff 2 or 3 blocks from the way's end still had 63 left, so it dug 21 to 26 blocks there without counting the rock reached, kept no way back out, and its later calls bridged out again from pits in the cliff 5 or 6 blocks under the old bridge; scenario `bridge-far`, old 1 of 4, new 4 of 4). The `pillar-strand` check builds a lava sea in the Nether with a one-wide bridge 30 blocks long from a shore 7 blocks deep and 40 blocks of open lava past its end, and gives the search 2 calls. From the top of an 11-block pillar on the bridge's end with no blocks, the code before ended every call in 0.0 s at the top, 2 runs of 2. The new code went down all 11 and on with 50, 61 and 7 blocks, 3 runs of 3, two of them digging the floor at the top of the shore (11 and 15 blocks); before that fallback, 2 runs of 3 ended by the shore with none, the shore's only rock under their feet. From the bridge's end with 11 blocks and a lump of rock 8 blocks up and 4 aside, the code before towered 8 blocks towards the lump in 1 run of 2 (and lava ran in on it on the bridge). The new code never went more than a step over the bridge in 3 runs of 3: two ended 47 and 67 blocks past the bridge's end with 126 and 28 blocks; the third walked 23 blocks back out along its bridge, bridged 47 blocks past the end and was back at the end with none when its 2 calls were up. Before each leg, with under 48 uses left in all its pickaxes, it makes a new one from what it carries (`keepPickaxe`: a diamond one from three diamonds, else iron, else stone, the sticks from sticks, planks or a log), as a player crafts a new one mid-trip, and `killBlazes` does the same at the start of each call. A leg digs 30 blocks or so and a call some 200: side run 8's iron and diamond pickaxes (83 uses left on the diamond one) both wore out in one call, and it tunnelled on by hand. Started in the Nether with a diamond pickaxe 31 uses from breaking, 3 diamonds and 2 logs, the new code's first call made a new diamond pickaxe on the way, dug 166 netherrack and had a fortress in sight 107 blocks off; the code before, started by the fortress, wore its pickaxe out on the way to a spawner 107 blocks off, and its next call, from 85 blocks off, made none and picked up nothing it dug (one run each). Its bridges leave the last 16 blocks in the bag (the walls round the bot take 12), as a player keeps the last of a stack back, and it walks back to rock for more from there: side run 9's bot (unrecorded) laid all 125 of its blocks in one call's bridge, 99 blocks over a soul sand valley; at its end, with none, a ghast saw it, its walls were left with a gap, and 15 calls in a minute went 0 or 1 blocks each until an explore took it off the bridge. In the `pillar-strand` check's `reserve` case, from the shore's edge with 40 blocks and open lava ahead, the code before was down to 0 blocks out over the lava in its first call (one run; another run of it went for a fortress in sight instead); the new code never had fewer than 16 out there in 2 runs of 2, and got 24 and 49 blocks out from the shore. Where the pathfinder will not take a step of the way back to rock (it keeps a block's width from lava, and its costs for lava a block off, even corner to corner, and for an edge over lava add up to more than it will pay for one step), it now walks the way's level cells one at a time by hand, sneaking, never into a cell with lava beside it or over it, and takes the pathfinder again from there: recording 68's bot, out of blocks on its own bridge, had a way back that went round a corner of the bridge a block off a lavafall, corner to corner, and 73 calls in 12 minutes each walked 8 or 9 blocks towards it and dug nothing. The `bridge-corner` check builds that corner in a sealed lava cavern (a bridge 17 blocks long to a turn, a lavafall falling a block off the turn, corner to corner, and a bridge 26 blocks long on from the turn to a shore) and starts the bot on the first bridge 10 blocks from the turn with 2 blocks; it passes when the first walk back to rock digs 16 blocks or more. The code before walked 9 blocks and dug none in its first walk back, 4 runs of 4, though its legs got round the corner to the shore in the same or the next call, which recording 68's never did; the new code walked 30 blocks and dug 46, 4 runs of 4. Neither was ever in lava. |
| `killBlazes(n)` | Waits by a blaze spawner up to 40 s, the longest gap between spawns (walking on through the fortress to find one), and fights blazes until n more rods are in the inventory. Under 14 health it backs off until no blaze is within 28 blocks (they shoot from 20 and more, and in the Nether there is no water to put the fire out) and heals to 18 before going back in; it stops to report if health stays under 12. With a bow and arrows (or snowballs) in the inventory, a fight shoots a blaze or ghast that hovers in sight more than 4.5 blocks off, leading it as it moves, and takes the sword back for when it comes close. Under its spawner's fortress or far from it, it goes on up (through the rock if it has to) past blazes it can't see, stopping only for one in sight or within 6 blocks: a bot 11 blocks under a spawner stood there for blazes it could neither see nor reach. Where a blaze died further off (shot by it or by the reflexes), it walks over for the rod once no other blaze is in sight to shoot, unless the rod fell into lava: a bot shot five dead 18 to 25 blocks off, picked up only what lay within 8 blocks, and had no rods. With 7 or more blazes within 20 blocks it leaves them (they despawn once no player is within 32 blocks of them), and for 5 minutes goes to no spawner, and walks to no fortress floor, within 40 blocks of where it left them; with nowhere else to go, it waits 40 blocks off. Nor does it walk in beside a spawner it cannot see into (as it does after two fights with blazes out of its sight and reach, see the `walkin` case in Testing) with four or more blazes within 20 blocks: it leaves them the same way. Recording 85's bot, with a bow, fell back from 6 blazes round a spawner in its room at 92:58 and, 81 s later, back by it after a second fight with one it could not see, walked in beside the cage among them (the crowd is fallen back from again only a minute after the last time): its walls were refused for 6 s with blazes in their cells, it went from 18 health to 9 alight, the flee found no way out, and it burned to death at 94:32, losing its gold helmet, iron armour, shield, iron sword, bow and 30 arrows (fixed: it leaves them for a few minutes instead; scenario `blaze-spawner --case walkin --room 5`, old 2 of 6, new 6 of 6; not yet in a live run). The walk back over to the fortress's nearest floor from off it ("not at the fortress yet") kept to this only from the fix below, and the crowd was marked where the bot came out of its tunnel or box, not where the blazes were: bench job1239's bot (the bench on the rails commit) tunnelled 24 blocks off from 7 blazes round its hole, and each call after walked back over to the same floor, saw them and left again, 6 calls in a row with no blaze killed (fixed: that walk goes to another floor of the fortress within 96 blocks and 40 or more from the crowd, else the bot waits 40 off; the crowd is marked where it was; the wait ends once the crowd is gone, not only at its 5 minutes; scenario `blaze-spawner --case crowd`, old 0 of 2, each walking back over into the crowd twice (its first run, on an earlier form of the check, walked back 3 times by its log), new 3 of 3, never; the rods were no more for it, 8, 5 and 2 to the code before's 8, 5 and 5, see Testing; not yet in a live run). Walled or dug in by the reflexes with four or more blazes about and healed to 16, it tunnels off through the rock the way most away from them, closes the tunnel behind it after three blocks, and keeps clear of them in the same way (`slipAway`; the next turn starts 20 s into the shelter, and the reflexes open it no sooner than 90 s in): a stage bot came out of its walls at full health twice in a minute to 3 or 4 blazes, dug in, came out of the hole to 7 blazes and a skeleton, ran into wither skeletons, and died among them. In the slip-away scenarios (three blazes, then two more once it is walled or dug in, rock on one side; `slipAway` called straight) it tunnelled 16 blocks off and closed the way in, 6 times in 6 from walls and 3 in 3 from a hole. In a stage run it tunnelled 24 blocks off from 17 blazes round its hole. With no rock round its walls to tunnel off into (on its own pillar, on a bridge one wide), it boxes a way out instead, walled in as it goes, as a player boxes a way out block by block (`coveredWay`): each step walls round the next cell first (its sides, roof and far end, and a floor where there is none), then opens it and steps in, down its own pillar where that leads further from them, else across, until 22 blocks from the spawner, out of its range. It goes from the spawner only with three or more blazes within 20 blocks and the spawner within 20 blocks, else from the middle of the crowd round it, and keeps clear of where it left only a crowd with three or more blazes in it (`crowdToLeave`): wither skeletons alone make no more blazes at a spawner and drop no rods. Recording 81's bot, walled in on a bridge 22 blocks from a spawner with 6 wither skeletons about and no blaze within 20 blocks, boxed a way out 1 step "from" the spawner, marked a crowd of blazes left there, and passed over 3 rods lying 22 to 35 blocks off for it until each was gone after 300 s (unit test; not yet in a live run). The reflexes leave such a walk alone (no fight, flight or hiding from what is outside the new walls): with the walls only handed over to the code, the fight reflex went for blazes 1.4 and 2.9 blocks off beyond them and broke the walk off twice in two turns. Recording 53's bot, walled in on its own pillar 6 blocks from a spawner, stayed there 10 minutes while the blazes about went from 2 to 19, came out among them at full health when the reflexes took the walls down, was burned down to 6 health, and had no rods. In the pillar scenario (walled in on top of its 24-block pillar beside a spawner, three blazes summoned and more spawning, no bow, 6 turns of up to 8 minutes) the code before stayed in its walls 5.7 blocks from the spawner in 2 of 2 runs, with 6 to 14 blazes about; the new code went 22 steps down its pillar under cover to 23 blocks off in its first two turns in 2 of 2 runs, never losing a point of health, and ended 26.1 blocks off. With too few blocks for that (under 20) and ground no more than 12 blocks under the walls, it digs out the block it stands on and comes down, at 16 health or more and only where the fall leaves 10, onto no lava, fire, water or magma and nowhere near mobs on foot, digs straight into a covered hole there and tunnels off through the rock from it, which gives back blocks (`dropOutOfWalls`); with a crowd of four or more it does this rather than keep its walls as a camp further than 5 blocks from the spawner. Recording 73's bot, walled in on its own bridge 13 blocks from a spawner and 10 blocks over a warped forest with 12 blocks left, kept its walls as a camp for 8 minutes, where no blaze came within reach, then waited in them for over an hour at full health with 8 to 12 blazes about, with no rods (not yet in a live run; scenario `bridge`, see Testing). It boxes a way out of the reflexes' hole in the same way, and so does a walk elsewhere (`travelTo`, `explore`) that starts in walls or a hole with four or more blazes and wither skeletons about (any at all, at 10 health or less; see `travelTo`): recording 66's bot, dug in 3 deep under a spawner in a block of nether bricks at the end of a fortress bridge, open air all round it, was sent back for food with 67 netherrack and 62 cobbled deepslate in its bag and stayed in that hole turn after turn, as the covered way was for walls only. In the covered-hole scenario (that hole copied into the arena: the block of bricks under a spawner at the end of a bridge 5 wide over a 40-block drop, 3 blazes without AI and 4 more once it has dug in, 126 blocks in the bag, `leaveCrowdUnderCover`, the first step of `travelTo`, called straight) the code before stayed in the hole 2 times in 2, as recording 66's did; the new code boxed its way 21 steps along the bridge to 22 blocks from the spawner 3 times in 3, in under 50 s each, losing no health. Recording 44 left 8 blazes round one spawner, and its next turn went to another 30 blocks from them, where it hid from 4 to 9 at a time for its last 6 minutes. Checked by the unit tests only: a test arena with two spawners 30 blocks apart did not tell the code before from the code after (both left the crowd and went to neither spawner in one run each), as in the open the blazes followed the bot. Only a fortress's spawner, with nether bricks within 7 blocks, and none in a place it has marked to keep away from: recording 50 dug its way to a bastion's spawner (magma cubes, among blackstone) past the piglin brutes it had run from three times there, wore out its diamond pickaxe on the way, and was killed by them. The scripted planner calls it only with nether bricks in sight. Bricks in sight are not the fortress reached (a fortress search's turn can end with them far off): more than 16 blocks from the nearest fortress floor, it goes over to that floor first, on a bridge of its own where it must (`approach`, as `findFortress` goes to a fortress it has seen), takes the walk up again after a blaze breaks it off (three times at most), and hands back to `findFortress` if it cannot get over, rather than set off on through the fortress from out there, as recording 75's bot did from its own bridge over the lava sea, to its death (see the perch check in Testing). A fortress floor it walks to counts as reached only once the bot stands on its level, not near it underneath (`approach(..., { stand: true })`): the walk could end in a bridge's support or in its floor, 2 blocks under the goal, and call it reached. Well under a floor with no way up found, it pillars straight up to it, digging what is over its head (`towerUp`), as a player pillars up to a bridge; low on blocks, it digs basalt and blackstone as well as netherrack. Side run 1's bot (unrecorded), out of blocks on a basalt island in a lava lake under a fortress bridge 18 blocks up, with 5,310 basalt and 962 blackstone within 16 blocks, looked only for netherrack and gave up 30 of the bridge's floors, about a second each. In the bridge-up test (`npm run test:bridge-up`: a 5 by 5 basalt island in a lava lake in the Nether, a bridge 16 blocks over it on a support beside it, no blocks carried, two calls of 55 s), the code before ended under the bridge or in its floor in 3 of 3 runs, each time saying it had got there; the new code stood on the bridge in 3 of 3, after 45, 74 and 62 s, losing no health (earlier versions of the change: 2 of 5). Where the floor is level with the bot but across a drop, it bridges over to it in straight legs of blocks, as the tunnels do, since the pathfinder will not build over a drop (`approach`'s last step). In the approach-down test (`test/integration/approach-down.ts`: in the Nether, on a one-wide walkway 7 blocks over a fortress-brick floor 10 blocks east of it, 18 nether wart blocks carried, as on recording 62's perch), the code without this step got down to the floor's level 4 blocks short of it, and the walk on to it found no way, in 2 of 2 runs; with the step it stood on the floor in 5 of 5, after 17.5 to 17.9 s, losing no health (and in 7.9 s with 64 netherrack, 1 run). Told by `killBlazes` that no spawner in this part of a fortress can be got to, the scripted planner goes round it with `findFortress` in another direction each time: side run 1's scripted bot called `killBlazes` on the same floors out of its reach 276 times in 15 minutes. It walks over to where a blaze died for the rod only where fewer than 4 blazes (as many as it falls back from) are within 16 blocks of the spot and no crowd was left there in the last 5 minutes; those spots are kept for a later call (a crowd's rods are fetched by a covered way, as above, where they lie on the bot's own floor). A crowd left counts as gone once the bot is within 48 blocks of where it left it (near enough that any blaze still there is known to it) and at most one blaze is within 32 blocks of that spot, the rest shot from walls or despawned (`crowdGone`): then neither its rods nor its spawner are kept away from. Recording 71's bot, walled in 22 blocks from a spawner where it had left a crowd of 8 blazes 99 s before, shot 5 dead through a window with one left 24 blocks off, and its next turn held back from the 5 spots where they had died, 18 to 24 blocks off ("a crowd left there lately"), and set off for another spawner 59 blocks off; it picked up no rod in the whole run. In the crowd-gone check (see Testing), the code before went off 40 blocks to wait and had none of the 3 rods in 2 of 2 runs; the new code walked over and had all 3 in 16.0 to 16.1 s in 3 of 3 runs, and with 3 blazes still by the spot it held back as before (2 of 2 runs, as the code before in 1 of 1). In a fortress benchmark run (job745, run 3) the bot walked back six times in 8 minutes to the same 2 drops beside a spawner with 10 to 19 blazes round it, was turned back by them each time, and had no rods after 20 turns. With the limit at 3, the next benchmark's first run (job759) held back from 7 drops by a spawner with 3 blazes about (the reflexes had shot them from walls 15 blocks off), lying 2 blocks below the bot, where the covered way does not go; it then fell back from 5 blazes, left 7, and had no rods 12 turns in. A walk over for a rod that stops for a blaze come into view, the rod still lying there and under 270 s old, is set out on again after that fight, three walks at most to each spot. Side run 19's bot shot a blaze dead 18.7 blocks off, set out for its rod 12 s later, stopped 9 s into the walk for another blaze 7.6 blocks off and 4.8 below that it could not reach in two tries, and, with the spot already off its list, went off to wait 41 blocks from a crowd it had left; the rod, fallen 12 blocks, was gone after its 300 s (fixed: since the code of 17 December 15:26; scenario `crowd-gone --case cut`, see Testing, old 0 of 3, new 3 of 3; not yet in a live run). |
| `travelTo(x, y, z)` | Goes to a far place (a remembered portal, a base) in legs of up to 64 blocks, walking where it can and tunnelling where it can't; says how far is left when a call runs out of time. A place within 32 blocks across and 24 or more below it digs down to first, straight or by stairs, and then goes across: recording 40, 114 blocks over its portal and 7 across, took 2½ minutes to get back to it, two minutes of that on walks through the rock (one leg of 7 blocks, one of 3, then a 20 s plan that found no way). The other way, a place within 32 blocks across and 24 or more above, with rock over the bot, it climbs up to first, as `climbUp` leaves a mine: recording 42, at y -31 with sheep seen at y 93 and 16 blocks across, spent 6 minutes on walks through the rock, 2 to 7 blocks a turn, and met a skeleton on the way at 8 health. In the Nether, a gap in its tunnel with nothing to bridge it digs some blocks out of the rock round about first (netherrack, basalt or blackstone; `restockFiller`) and tunnels on: recording 56's bot, on its way back to its portal for food, stopped at a drop with none left and called it 167 times in 14 minutes, 0 or 1 blocks each. In a fortress it takes them from the fortress's walls and ceilings too (nether bricks; never the floor it stands on): recording 65's bot, down to a handful of blocks by a fortress with 3,494 nether bricks and 42 netherrack within 16 blocks, found no rock to dig, and its legs stopped at "a gap ahead" for minutes. In the brick test (`test/integration/brick-restock.ts`: a corridor of nether bricks over open air, no netherrack, basalt or blackstone within 32 blocks, the bot with 2 blocks), the old code came away with none in one call; the new code had 22 after one call of 32 s (22 and 23 in two earlier runs), the floor whole. A tunnel in the Nether stopped by lava below y 41 (the lava sea's top is at y 31) pillars straight up to y 41 first (`towerUp`) and goes on from there (`netherLeg`): the tunnel bridges no gap with lava in the 8 blocks under its floor, so from feet at y 40 or more it bridges the sea. Recording 64's bot, on its way back to its portal for food, called it six times from the lava sea's shore at y 32 and 33, each stopped at once by lava in the floor ahead. In a test from a walled walkway at y 32 at the edge of a built lava sea 65 blocks across, the old code went 0 blocks in each of 4 calls ("lava ahead"); the new code pillared up 9, bridged across at y 41 and arrived in one call of 31 s, never in lava. The pillar goes up from magma too: magma is no place to stop, but it is a floor to build from, and a step off it. Recording 71's bot stood on magma at the tip of a spit of land in the lava sea, where each leg's tunnel was stopped by lava ahead; on that terrain, copied to a test server, the pillar from there went 0 blocks before ("nothing to stand on") and 8 now, to y 41 in 3.6 s. At y 40 or more with the sea ahead (open lava at the sea's height under 2 or more of the columns 2 to 24 blocks on), it crosses on a bridge of its own at that height, not by a walk, which takes it down to the sea's level and on under it: first it digs blocks enough for the way across from the rock at the shore (as far as it sees the sea go, and 8 more, or 24 more when the far shore is out of sight; a stack over that; with a blaze within 32 blocks or a ghast within 64, three blocks a block of the way, for the rails each side (see `tunnel`), 192 at most), and out on its bridge with too few it goes back along it to the rock for more. A tunnel stopped by the sea's lava with too little of the call left to go up over it goes no further in that call, and the next call goes up first, from the nearest column clear of lava when the rock over its head is not safe to dig. Every walk in the Nether pays 4 more for each step under the lava sea (lava over it at the sea's height or below), so it keeps out from under the sea where there is another way, and its search counts each block below the sea's top (y 31) as 2 more in its guess of the way left, so it looks first at ways at the sea's level or above and a walk that runs out of time stops at the highest of its best ends (a walk past the far shore went down through rock with no lava over it, where the step cost does not count). It also counts each block more than 8 over the higher of where the walk set off and where it goes as 2 more, and, where the place is 16 or more below, each block over that as half a block more, so a walk climbs no higher than it must (recording 80's bot, on its way back to a portal at y 45, was built up to y 111 in three calls and dug on through the rock near the roof, where its pickaxes wore out). See the sea-stop check under Testing. In the Nether, a place within 32 blocks across and 4 or more above with lava over the bot's head (in the rock under the lava sea) is got out from under first (`outFromUnderLava`): across at its own level to the nearest column within 24 blocks with no lava in it or beside it up to the place's level (the walk digs through the rock; tunnel legs where it gives up), straight up that on a pillar of its own, then across at the place's level. In the under-lava test (`test/integration/under-lava.ts`: a tunnel at y 20 under a lava sea from y 23 to 31, the place 13 above and 1 across on a soul sand crust over the lava, solid shore 11 blocks west), the code before was still at y 20, 15 blocks from the place, after 4 calls and 213 s; the new code went 13 west under the rock, pillared up 13 and arrived in one call of 14 s, never in lava, and in 14 s again in a second run. In the Overworld, a tunnel stopped by a drop ahead (the tunnel drops 3 blocks at most) with the place 8 or more below digs down there, up to 16 blocks at a time (`digDown`); with the place less far below, it tunnels 12 blocks to one side. Side run 7's bot (unrecorded), at y 4 in a mineshaft with its portal 411 blocks off and 59 below, called it 19 times from 53:27 to 66:24 and went 11 blocks in all, its tunnel stopped at the same drop each time. In the drop-ahead test (`test/integration/drop-ahead.ts`: a tunnel at y 4 in stone, a ravine 10 blocks wide and 40 deep across the way, the place 158 blocks west and 40 below), the code before went 10 blocks west in its first call and none in the next two, none of them down, and stayed on the near side of the ravine; the new code dug down 32 blocks at the ravine's edge, went on along its floor and through the rock, and arrived in its fourth call, 166 s in all, at full health. That needed the fix to walks below (the goal left set): before it, each dig down stopped after 1 to 3 blocks with "Digging aborted". Before each leg, a pickaxe all but worn out (under 48 uses left in all) is made again from what the bag holds, as `findFortress` and `killBlazes` already did (`keepPickaxe`; not again in a call once a craft fails), and with a weak pickaxe (under 128 uses) a leg is cut to what it can dig (half its uses less 12, 8 blocks at least): side run 9's bot (unrecorded), on its way back to its portal for food some 500 blocks off in the Nether, had worn out its diamond pickaxe and then a stone one, and dug on through the netherrack by hand for 14 calls (13 minutes), 7 to 27 blocks a call and mostly 11 to 13, with 27 blackstone and 2 sticks in the bag. With no diamonds, iron or stone for one, it is a wooden pickaxe from the wood carried: later the same bot, its blackstone laid in bridges, stood at a gap 75 blocks from its portal with no pickaxe, no blocks and 3 planks, 2 logs, 5 warped stems and 2 sticks in the bag, every call 0 blocks. In the walk-pickaxe test (`test/integration/walk-pickaxe.ts`: solid netherrack, side run 9's bag, `travelTo` 60 blocks east for 55 s), with its blackstone the code before went 12 blocks with no pickaxe in each of 2 runs, and the new code made a stone pickaxe (and a spare when the first was worn down) and arrived in 50 s in each of 3 runs; with its wood only, the code before went 12 blocks in each of 2 runs and the new code 36 and 35, making two wooden pickaxes each time. At 8 health or less with a blaze or a wither skeleton within 48 blocks (as far as a blaze follows and shoots from), every leg goes through the rock (12 blocks at a time, at its own level) instead of walking, as a player at two hearts keeps out of a blaze's sight; and from the reflexes' hole or walls at 10 health or less, a single one of them about is enough for it to leave under cover first (see `killBlazes`), where at more health it takes four. Recording 71's bot, out of food in the Nether, dug in 3 deep beside a blaze spawner at 4 health and was down to 2 there 30 s later, with 3 blazes about; the next turn sent it back to its portal to eat, the walk dug 2 nether bricks on its way up out of the hole, the flee reflex ran 0 blocks, and a blaze killed it 6 s after the turn began. In the `slip-away-travel-low` scenario (dug in by the reflexes from 3 live blazes, no chestplate, then down to 2 health with food under 18 and nothing to eat, and `travelTo` for 60 s to a place 44 blocks south, at the far end of a ridge of netherrack that runs beside an open floor), the code before set off up out of the hole with the blazes about (2 blocks up in one run, out onto the open floor in the other) and a reflex took over within about 2 s (it fled in one run and walled in in the other), 2 of 2 runs failed; the new code tunnelled 24 blocks off, then went three legs of 12 through the rock, and arrived at 2 health with no reflex taking over, 3 of 3 runs. With only the first half of the change (leave under cover, then walk), the bot tunnelled off and then the walk climbed straight up out of the rock to the open top of the ridge, about 30 blocks from the blazes, and went on in the open (5 runs; it got there alive each time). With water on the way (a leg's walk refused as too far under water, or a tunnel stopped at water), or afloat 24 or more blocks over the place, it goes ashore first: to the dry ground nearest the place, on foot or swimming at the surface (cutting a step into a bank a block over the water), and digs down from there when the place is far below (see the sea-portal check under Testing; recording 72 went 17 minutes no closer to a portal under the sea). In the Nether, when two legs in a row toward the place get nowhere, it goes back the way it came: along its own trail since it came into the Nether (the points `recoverItems` walks), from the trail's point nearest it to the one nearest the place, loops cut, a waypoint every 6 blocks, as a player who has walked out onto the end of a bridge with no blocks turns round. A walk back along the trail toward the same place goes on first in the next calls for 10 minutes, or until it gets there, so the straight line does not take it back out to where it got stuck. Recording 75's bot, sent back for food 543 blocks from its portal at 7 health with no food and no blocks, stood at the end of a fortress bridge that stopped short over the lava sea, where every leg was a walk refused at its health with blazes about and a tunnel stopped at "a gap ahead": 12 calls of 0 blocks from 132:34, with an `explore` that went nowhere after every third, until a blaze set it alight there at 133:49 and it burned to death (134:07); it had come to the fortress through its own tunnel 30 blocks south (fixed: trail-back old 0 of 2, new 3 of 3; see Testing). Before its legs in the Nether it goes home the way it came where it can (`trailHome`): to a place 32 blocks or more off that its trail since it came into the Nether passed by (its portal), along that trail, when the way along it is no more than 1.75 times the straight line and 32 blocks more, joined where the way over to the trail (its length across and twice the height between, 40 at most) counted three times over and the trail from there are shortest, its loops cut, and never back within 40 blocks of a crowd of blazes it left (nor nearer to it than the bot is, less 4), as a player goes home through their own tunnels and over their own bridges, which cost no pickaxe and no blocks, rather than dig a new tunnel. Recording 83's bot, sent back for arrows 650 blocks from its portal at 64:07, went straight there in 10 calls, digging some 600 netherrack, used up every pickaxe it had or made on the way (stone ones from the cobbled deepslate it carried, then a wooden one from its last logs), and came out of its portal at y −54 at 76:54 with no pickaxe and no wood. From 70:34 on it went 3 to 13 blocks across from and 8 to 18 under its own bridge from the way out, and built a second bridge under it across the lava sea. On its trail as rebuilt from its turn positions (a point every 3 blocks on straight lines between them), the new rule takes it up onto its old bridge from 70:34 on; before that it was 50 to 94 blocks across from its way out, or by the spawner where it had just left 6 blazes, and it goes straight as before (fixed: home along its own trail; scenario `trail-home`, old 0 of 2, new 3 of 3). With no such way on this visit's trail, it takes the trail of an earlier visit to the Nether, the newest that has one, either way along it: out the way it went to the place, or back the way it came from it, as a player back from a trip through the portal for food goes back to their fortress through the tunnels they dug the first time (scenario `nether-recover-trail --mode travel`, old 0 of 2, new 2 of 2). And where a walk along its trail got to no waypoint at all, the bot still about where it set off, it does not walk that trail again from within 3 blocks of there toward the same place for 10 minutes, and the legs get the call. Recording 85's bot, back for food from 752 blocks out, came home along its trail to 135 blocks from its portal, where from 167:09 it stood under the rock by a lava pool: three calls each spent their 50 s failing the same three waypoints and left no time for a leg, 0 blocks a call, until the planner moved it on at 170:22 (unit test; not yet in a live run). A crowd it got away from under cover in the last 5 minutes (one of blazes, or of wither skeletons and the like, see `leaveCrowdUnderCover`) that lies on the straight way on, it goes round: first a leg aside, far enough to pass 24 blocks off, then the other side if that leg gets nowhere, and with no way round either side it stops and says so rather than go on through them, as a player who has just got away from a crowd goes round it, not back through it. Recording 86's bot, out of food in walls in a fortress with 7 wither skeletons about, was sent back to its portal 510 blocks off at 78:45: it boxed a covered way 9 blocks off from them, then walked back along it and on past its end, met one of them 3 blocks off at 79:32, and was dead among 6 at 79:47 (fixed: a crowd of walkers left under cover is kept as one of blazes is, and the way on goes round it; scenario `crowd-round`, old 0 of 2, new 3 of 3). |
| `restUp(health)` | Stands still and lets health come back, eating to keep food at 18 or more (health only regenerates then); stops if a hostile mob comes close. The hunting skills rest like this between fights instead of giving up. |
| `waitOutNight()` | At night on the surface with no bed and no armour: once the action ends the agent waits between turns, paused, while the dig-in reflex makes a covered hole three deep where it stands (or within 5 blocks), and the reflexes climb out at daybreak. Throws by day, in the Nether or the End, and where there is no spot to dig in close by. The agent gives up the wait after 40 s with no shelter up, when the bot leaves the shelter, or after 12 minutes. As a player does on the first nights, rather than hunt or chop in the dark. |
| `hideAndHeal(health)` | Badly hurt with monsters about: the same covered hole as `waitOutNight()`, day or night, but the wait ends once health is back to `health` (14 by default) and no hostile mob is within 10 blocks (or 30 s after it healed), at morning, or after 4 minutes. The reflexes eat in there. Throws when health is already that high, with food under 18 and nothing to eat (health would not come back), and where there is no spot to dig in. The scripted plan calls it at 8 health or less at night in the Overworld, before going back for dropped items. |
| `goToSeen(kind)` | Walks back to where animals of that kind (or `'food'`, `'wool'`, `'feathers'`) were seen in the last 20 minutes, up to 400 blocks off, and says whether they are still there. |
| `recoverItems()` | After a death: walks back to where it died and picks the dropped items up before they despawn (5 minutes near them: items age only in ticking chunks, so gear left in the Nether keeps while the bot is in the Overworld, and it goes back through a nether portal within 32 blocks for it), over several calls if it is far; says so when they burned in lava or lie out of reach (in a flooded cave under rock, unless the way out to air is 10 blocks of swimming or less, a dive a player makes for an iron pickaxe and a bed). An item it has twice failed to get to (down a hole, bobbing in a flooded cave) is left, so the bot doesn't spend minutes on a few cobblestone. To a spot underground, or far above or below it, it goes back the way it came: the bot keeps a trail (a point every 3 blocks it walks, the last 1200 in each dimension), and walks it in short legs from where joining it is cheapest, loops cut out, down its own stairs; one path from the surface to a mine 60 blocks down is more than the pathfinder can plan in time (recording 20 lost its iron gear at y 6 that way). Failing that, over the spot first, then down. With no pickaxe and the drops under rock or 3 or more blocks down, it makes one first, as a player knocks one together: stone if it carries 3 cobblestone, wood otherwise (from the wood it carries, or logs within 48 blocks), and another when that one wears out on the way. The death note in the next prompt suggests it, and the scripted planner goes back again after one failed try while the items last. Where the items lie is checked before any walk, from the other side of the portal too, and a bot in the Nether with no weapon and no armour goes back through the portal, where the lost milestones come first: recording 50's bot, killed by a piglin brute in a bastion at 60:34, went back through with nothing, found there that its gear lay among the brutes, and then searched the Nether for a fortress holding a crafting table. The death's place is looked up in the dimension it died in: recording 80's bot, killed by a wither skeleton beside a fortress where it had just fled three mobs (which marks a place dangerous), came back to life in the Overworld, where the place was looked up and nothing found, and walked 5 minutes down its mine to its portal before `recoverItems`, there, found the danger and left a diamond pickaxe, iron armour and 5 diamonds. As the Nether keeps them while the bot is away, things left in a dangerous place across a portal are now kept for later instead: the death note and the prompt say to leave them until the bot has a sword and two pieces of armour, and then to go back through the portal for them, as the prompt's usual line says once it has (unit tests in `deaths.test.ts`, `recoverden.test.ts` and `world.test.ts`, which fail on the code before; not yet in a live run). So too in the same world when the bot comes back to life more than about 160 blocks from them, where they do not age either: recording 85's bot came back to life about 650 blocks from where zombies from a spawner killed it, and the items were given up there (see the spawners above) (fixed: kept for when it is geared, as across a portal; unit tests in the same three files, which fail on the code before; not yet in a live run). For the blazes a sword is not enough: with no iron or better chestplate it goes back the same way (`portal.test.ts`). Side run 2's bot ran from 12 blazes at a fortress and burned to death on a magma block with its iron chestplate, shield and iron sword; it came back through the portal with a stone sword and nothing worn, failed to reach its gear, and set off for the same pair of spawners. And a third walk that finds no way to the same spot leaves the items: that bot was stuck on one spot 22 blocks short three times. Nor does it cross a portal for common blocks and wood: killed again by a piglin with only netherrack, wart blocks, magma and quartz on it, the same bot set off back through the portal for them. A death counts as in lava, its drops burned, when any part of the bot's body is in a lava block (as the server counts it) or it is over lava with nothing under its feet, not only when the client's physics says it is in lava. Side run 12's bot burned to death half in a Nether lava pool at y 31: the message was "burned to death", which says nothing of lava, and the physics flag was off at the moment of death, so its iron sword, 3 diamonds and bucket counted as lying there to fetch. It came back to life at the surface, made a stone pickaxe and dug toward its portal 150 blocks down, wearing out two stone pickaxes and a wooden one on the way. Twelve minutes after the death it was 3 blocks over the portal with no pickaxe and no wood, and it was still there 37 minutes later, when the run was stopped (see `climbUp` and walking). The deaths unit test has that death: lost for good now, and on the code before, not. In the Nether, a leg more than 12 blocks across goes by `travelTo` (tunnels, a pillar up out of the lava sea, a bridge at y 41), not a walk. Recording 71's bot, killed by a blaze 71 blocks north of its portal and 37 above it, came back through for its gear, and each walk toward it led to the tip of a spit of land in the lava sea, 30 blocks off, where the next search for a way ran out of time with the bot standing on magma (see hot floor); after four turns of that a piglin killed it there. On that terrain, copied to a test server, the code before got no closer in two calls from beside the portal (to the tip of the spit, 70 blocks to go, then no way) and found no way from the tip in one; the new code was at the spot after two calls from beside the portal in 4 runs of 5 (71 to 109 s in all; 13 blocks short in the fifth), and after one call from the tip in 2 runs of 2 (57 s each). In the Nether the walk back along its trail joins it at most 40 blocks off (as `trailHome` counts it), the way over to it counted three times over, not once; a trail joined farther off is not walked, and the legs go as before. And a trail walk that ends short with its time nearly used, 3 waypoints or more along, says so and asks to be called again, rather than walk a leg with the seconds left. Recording 85's bot, burned to death by blazes beside a spawner 1270 blocks from its portal at 94:32, came back through the portal for its gear at 143:32, after 49 minutes in the Overworld. Walking there had pushed the Nether part of its trail out of the 1200 points it kept but for the far end, so its way back joined the trail 1275 blocks off at that end; each waypoint "took too long to decide", and the legs after it dug straight at the spot. In 18 calls it wore out an iron pickaxe and the 6 stone ones it made on the way and got 780 blocks closer; at 159:34 it found no way for the third time and left the items 508 blocks off (a gold helmet, iron armour, a shield, an iron sword, a bow and 30 arrows). (fixed: each dimension keeps its own 1200 points, and in the Nether the trail is joined only within 40 blocks, the way over counted three times; scenario `nether-recover-trail`, old 1 of 4, new 4 of 4; not yet in a live run). In the reflexes' walls or covered hole, with a blaze within 24 blocks while it burns or is under 16 health, or with 4 or more blazes, wither skeletons and the like within 20 blocks (1 or more at 10 health or less), it doesn't go out for the items: it says how long they have left and to call it again once those are dead or gone. Side run 13's bot, walled in 2 blocks from where it had died by a blaze spawner and shooting blazes from its window, was sent back for its items: the walk dug the roof off its walls as the window shut at 14 health, alight; a blaze hit it at once, a wither skeleton came, and it was dead 14 s later (fixed: it stays in; unit test in `recoverden.test.ts`; not yet in a live run). |

A bow and arrows for the End (`src/skills/ranged.ts`):

| Skill | What it does |
| --- | --- |
| `makeArrows(n)` | Flint from gravel (it places a gravel block beside it and breaks it again until flint drops, mining gravel when it carries none; in water it swims out onto dry ground first, with no free spot beside it it walks to the nearest dry one, and boxed in with none within 12 blocks it digs one out beside its feet; drops afloat on water two or more deep are left be, not swum out after), feathers from chickens (any it can see, out to 96 blocks; with none in sight, back to ones it saw on the way, else out over the grass, the way most of it lies, 64 blocks a look while the call has time: two looks of 40 blocks in random directions found none in 3 of 4 runs), sticks, then arrows, 4 to a craft. A full stack takes several calls; each says how far it got. Gravel goes down and is broken again at about 1 s a block, with a stone shovel made first from stone in the bag (by hand, 2.4 to 2.8 s; recording 41's bot broke 12 to 22 a turn of 51 s). |
| `getString(n)` | String for a bow: cuts cobwebs within 24 blocks with a sword, or kills spiders, which roam at night (the plan works on the arrows by day and the string at night). |

Eyes of ender, the stronghold and the dragon (`src/skills/endgame.ts`, `src/skills/end.ts`):

| Skill | What it does |
| --- | --- |
| `huntEndermen(n)` | Fights endermen for pearls: in the Nether it heads for a warped forest, where they are common, and walks about in it while none is in sight (they spawn all over it) rather than leave it; after a dozen empty walks it tries elsewhere; in the Overworld it waits for night. Fights only one it can get at from where it stands (angry, about level with the bot, or close and in clear view) and walks down to the others (from a ledge above the forest, say); leaves one it cannot get at after two tries, or at once if it never turned on the bot; stops when health runs low. What it has learned about each enderman (missed twice, out of reach of the pit, left alone) is kept between calls for 5 minutes rather than starting over each turn, and a pit fight that ran out of time without a hit counts as one out of reach: one pearl hunt had 15 such timeouts on endermen it had given up on in earlier turns (not yet checked in a full hunt). One with a clear line from the bot's eyes to its head is looked in the eye on purpose, as a player hunting them does: it turns on the bot and comes to it, rather than being chased over rough ground (one at a time; angry ones in reach come first). Once one has turned on it, the bot fights it from a nook, as players do: beside a hillside it digs a tunnel two blocks high and two long straight into the hill at its own level; elsewhere it digs a pit three deep and the same tunnel off the pit's bottom; and it stands at the tunnel's end (it counts as in the nook only with a floor under it, and a nook it dug before is used again only if nothing has been broken or filled in it since: one bot counted itself in an old, broken one at each hop and was hit in the open). An enderman is three blocks tall and can't get into the tunnel; coming for the bot, it drops into the pit, 1.4 blocks off, where its reach (about 0.8 of a block past its body, sideways) falls short and the bot's sword does not. The bot hits it in the legs and looks at the ground between swings: an enderman that a player within 4 blocks looks in the eye teleports away. The hillside nook was added after a bot on a floor one block thick over a cave could dig no pit and fought two endermen in the open; a check on such a floor with a hill beside it passed 3 of 3, the bot ending two blocks into the hill with no health lost. Where there is no room for a nook where it stands (a thin floor over a cave with no hill, a ledge), it steps to the nearest spot within 6 blocks that has room, as a player steps onto solid ground first: one bot found no room in 19 of 21 tries and fought in the open, where endermen it could not reach stayed out of reach. Where no nook can be dug anywhere near (lava or water, open ground under the bot), it fights in the open as before. A plain 1x1 pit two deep was tried first: the enderman dropped into it beside the bot. One that is still calm and more than 4 blocks off after the walk up to it is left (a bot chased one for 25 s and got no closer than 12 blocks). One down in the forest 4 or more blocks below, with no way down the pathfinder can find, it goes down to as a player would (one bot set off for those 20 times in three turns and got 3 blocks each time): it drops down off the ledge, as far as leaves it at 14 health or more (8 blocks at most), else digs stairs down, stopping as soon as one is in reach or hits it. Neither with an angry one within 20 blocks: a bot whose stairs ended in a 9-block fall among angry endermen went from 13 health to dead in 6 s in the open (they teleport, so running is no use). The scripted planner sends the bot back through its portal to the warped forests by day, and by night too when it is deep under the surface (below y 40): side run 9's bot, back at its portal at y -54 after going back for food, tunnelled through deepslate for endermen for three turns at night, killed none and wore out its stone pickaxe. Checked by the unit tests only. An angry enderman that stays within 16 blocks of the bot but out of its reach (down a drop it cannot climb, across lava) does not come to it: one teleports towards the player it is after only from further off than that, and closer it only walks. A pearls bench run in a warped forest on 16 December gave up on 12 endermen in 30 turns as out of reach, 6 of them within 13 blocks of the bot. So after a fight that came to nothing, with such an enderman angry within 16 blocks and health 12 or more, the bot steps back to 19 blocks from it, once for each enderman, and waits up to 15 s, looking at the ground away from it, for it to come over; one that comes is fought as one that has just turned on the bot (scenario `stuck-below`, an angry enderman at the foot of a shaft walled in bedrock, 12 deep, with the bot on its rim: the code of 16 December 22:08 2 of 2, both by chance, as its digging for a nook took it up through the wall to 19 blocks off and the enderman came over, killed 35 and 36 s after the stare; new 3 of 3, stepping back on purpose ("stepped back 14 blocks to 19 from it, and it came over"), killed 26 to 28 s after the stare). Where no warped forest is in sight, the search goes on along one heading and, where that gets nowhere, turns right, then left, then back, the way it came last: it used to turn right each time, so its second turn took it back over the ground it had just crossed, and side run 15's bot, between lava seas in a crimson forest, went to and fro over some 300 blocks for 18 calls. A leg that dug 8 or more blocks at the shore for a lava sea ahead now counts as getting somewhere, as the next leg has the blocks to cross, in the search and in `travelTo` alike: the search used to turn away at once, the blocks dug for nothing (fixed: since the code of 17 December 04:16; unit test; not yet in a live run). |
| `findStronghold()` | Finds the End portal with as few eyes of ender as a player uses: throws one, walks 200 blocks off its line at 60° to it and throws a second, walks to where the two lines cross without throwing, and throws a third there to correct the guess, then follows that one (a throw every 220 blocks). Two lines that hardly differ mean the stronghold is 2,000 blocks or more on: it follows the line 800 blocks before the next pair. When an eye goes down, or points back the way it came, the stronghold is close, and it digs down until the end portal frames are in sight. Every eye that drops is picked up again, and one lying within 24 blocks (a throw a reflex cut short) is fetched first. A lake or the sea across the line, where a leg's walk is turned down as a swim under water and its tunnel stops at water: over it to the far shore, as `travelTo` crosses, and on from there, once a call (not yet in a live run; see the lake checks under Testing). Long trips take several calls. |
| `fillEndPortal()` | Puts an eye into every empty frame and says when the portal opens. From the water over the frames, or 8 or more blocks over or under them, it gets there by `travelTo` first (ashore, down from the shore, across under the water's floor), and says how far is left when that takes more than one call. The scripted plan for the `end_portal` milestone puts in every eye carried first; with frames still empty and no eyes left, it makes more from the pearls and blaze powder (or rods) carried, hunts endermen for pearls when there is powder for them, and otherwise says that blaze rods come from the Nether's fortresses. In the first stronghold check that got there (the bot found the portal room after two throws), that plan stopped at once on an error of its own at every call, 7 in a row, until the turns ran out: it handed a block search's plain coordinates to `blockAt` (fixed: each frame is read as a block; checked by a unit test, not yet in a live run). |
| `destroyCrystals()` | Shoots the end crystals on the pillars with a bow (or throws snowballs), aiming above them by as much as the shot will drop on the way, from 16 to 22 blocks out and from a new side after a miss, never from a spot under breath; it steps out of a cloud itself, and its walks go round them. When only caged ones are left, it opens a cage as players do: builds a tower beside the pillar up to the crystal, breaks a 3x3 window in the iron bars (not the crystal itself: it explodes), digs the tower back down, each dig waiting for the fall onto the next block, and shoots through the window. Caught by the dragon's breath up there, it digs three blocks down out of the cloud, and on while the cloud is level with it; a fireball fired at it up there, it digs four blocks down at once, before the fireball lands. With a cloud still over the tower it leaves the cage for later rather than wait under it, and digs its tower down to the island. A gap in its tower (the dragon breaks the blocks it flies through) it goes down through when the fall leaves it 8 health. Called while up a tower of its own, it digs that down to the island first (see the cage-tower check under Testing). On the ground it steps out of the way of the dragon's fireballs as `fightDragon` does, putting down the draw, and shoots from the same spot again after (a bench bot standing to shoot crystals was hit by one, 20 health to 16, in the run where the fight stepped out of the way of all 4; a unit test checks the watch for them; in the next bench run it stepped out of the way of all 3 fired at it while it shot crystals, and none hit it). After the step it stands there until the fireball has come down, as `fightDragon` does (two runs on, it walked back to where it shot from 2 s after stepping aside, and the cloud took it from 20 health to 16; fixed: the hold; not yet in a live run). First, on the obsidian platform a player arrives on, it gets off onto the island: a walk toward the island's middle with drops of 5 to 8 blocks allowed (from 16 health up), and if that leaves it on the platform, a bridge west (see the End arrival under Testing). |
| `fightDragon()` | Waits 13 blocks from the fountain (when the dragon lands there it breathes over everything in front of it), steps out of its breath, shoots it as it flies past (leading it by its speed over the bow's draw, and letting the arrow go only once its last look has reached the server: the release carries no look of its own, and mineflayer sends a new look only with the next physics tick, which threw the junk drops off; not yet checked against the dragon), steps out of the way of its fireballs, and runs in only while it perches, which it reads from the game's own phase for the dragon (sitting, flaming or scanning on the fountain): while it is landing or taking off, the bot keeps 12 blocks clear of it (16 from the fountain), since its head hurts then too, and when it charges the bot it steps 6 blocks to the side. Its hits reach as a player's do: 3 blocks from the eye to the box of the part hit (2.9 here, as in the fight reflex), and only along a clear line (a player's look stops at the first block, and the torches on the fountain's pillar are in the way of some). What a player hits are the dragon's parts, each its own entity with its own box: the head takes full damage, the rest a quarter plus one. But its head and neck also hurt whoever they touch (their boxes grown by a block), and on the ground every spot the head is in reach from is in that zone or in the flame it breathes while perched (10 s at a time, up to four times a perch: a cloud 5 blocks round a point 9 blocks out in front of it). So on the perch the bot goes down into the empty exit portal under it, a block lower than the ground round it: below the head and neck whichever way the dragon turns (it turns to face the bot before it breathes), out of the flame, with the dragon's body in reach overhead, and hits the body. When the dragon sits low on its pillar, only the four spots beside the pillar are clear (right under its middle, nearer it than the neck's box comes on any side). It goes in while the landing dragon is still 20 blocks or more out from the fountain, or stays in the pit if already there, and waits right beside the pillar: coming down, it plans for the dragon sitting low, level with the top bedrock, where only the spots beside the pillar are below its head and neck. A bench bot waiting 4 blocks out in the pit, below the head and neck of a dragon sat a block higher, was hit by its head 4 times as it sat down low instead, from 20 health to 9 (fixed: the low seat is planned for, and a bot anywhere in the pit walks over to the pillar along the pit floor rather than up over the rim; a unit test checks it; in the next bench run the dragon sat low once, with the bot waiting beside the pillar, and did not touch it). As it takes off, a bot in the pit stays there until it is off: its wings sweep a box from 2 blocks below its middle up, over the pit floor but not into it, and bench bots that climbed out as it rose were hit by a wing (about 1.6 each through iron armour). With the dragon nearer, a bot not yet in the pit keeps 12 blocks clear of it and goes in once it sits (a bench bot walking in over the rim, 4.8 blocks from the dragon as it came down, was hit by its head; not yet in a live run). Out from under its middle it stands only while the way the dragon faces is fixed (the 10 s it breathes, only to hit its head, and back under it 2 s before they end): otherwise the dragon turns to face a player near it, and its head and neck come round onto any spot 3 to 8 blocks out. In a bench run the bot stood on its own cobblestone in the pit, 3.6 blocks from a dragon sat low on its pillar, on a spot clear of the head and neck only for the way the dragon faced as it breathed; when it turned to scan, its head hit the bot 7 times in 4 s (3.1 each through iron armour) and killed it (fixed: right under its middle only, and never up by the pillar's top, where a dragon still high as it came down had drawn the bot; a unit test checks both; not yet in a live run). While the dragon scans, a bot not under it and 5.5 blocks or more out keeps 15 blocks off (from nearer in it goes in, the quicker way out of reach), and goes in once the dragon stops turning. Hit by the head or neck out from under it, it steps out at once: sideways out of the head's line if ahead of it, else back. A walk in that set off before the dragon turned is planned again, round the head and neck as they are then (a second bench run's bot was hit twice walking in while the dragon breathed, 5 to 7 blocks from it). Walks are charged for spots its head or neck would touch, so they go round them: with it sitting, both ways its head may point, the way its yaw shows and (while it scans or roars, when it turns to face a player within 20 blocks) the way to the bot, each swept 18 degrees to either side, since the yaw seen can lag its turn. A walk in stops when the bot is hit on the way (more than 1.5 health) or the dragon turns more than 20 degrees, for the step out of its head's way and a walk planned again. A late-chain bot 16 blocks out, as the dragon sat down and turned to face it, walked in through its head: four hits, 18.4 health to 5.9, before the dragon head reflex took it out (unit test; scenarios `perch-approach`, `perch-approach-low` and `perch-approach-wide`, see Testing; live in the twelfth and thirteenth eyes-to-dragon runs under Results, which walked in 8 and 16 steps, all but one as the dragon came down to land, and were not hit at the fountain). Until now the bot stood on the ground 2.5 blocks out from the middle, under the neck, and hit the head from 3.5 blocks to its box: past a player's reach (the server lets a hit through up to 6), and on a dragon facing north-east, say, the neck's box (lined up with the world's axes, as every box is) came over that spot. Which way the head points: while it breathes, the flame cloud shows it; otherwise a guess from its yaw (the flame clouds have been within 10° of it), and if head hits do nothing, the other way. While breath covers every spot to hit it from, it waits outside the cloud. Its walks stop at the edge of a cloud (not one that sets off at an edge, which stopped before its first step), and the spot it waits at is moved round the fountain to one it can reach without going through any. It steps out of the breath itself, so the leave-breath reflex doesn't stop the fight and make the agent start it again. Each time the dragon strafes the bot it ends with a fireball at where the bot is then (the game puts it back to circling the moment it fires), which lands about 2 s later and leaves a cloud 3 blocks round: 4 health at once through iron armour. Of the 10 strafes that bench bots saw end during the fight, 6 hit them, standing on their spot to shoot. So as one is fired (seen as it appears, or from the dragon's phase when it isn't seen), the bot puts down any draw and steps 6 blocks off its line, onto ground with no breath on the way, on the side further from any cloud (a unit test checks the spot; in the next bench run it stepped out of the way of all 4 fired at it in the fight, and none hit it; one did as it shot crystals, 20 to 16, before the fight, where there was no sidestep then). Once off the line it stands there until the fireball has come down (3.5 s after it was fired), unless another is fired or breath reaches it: in the run after, one of the 4 it stepped away from in the fight still hit it, 19.3 health to 15.3, because it walked back toward its aim, over the spot where the cloud came down (fixed: it holds the spot; a unit test checks the hold; not yet in a live run). The step goes about 6 blocks from where the bot stood: straight off the line to either side first, then slanting (60 or 120 degrees off it), then a block further or nearer, then 4 blocks any way; a cloud the bot already stands in, or at the edge of, bars only a way further into it. In the run after, with an earlier fireball's cloud 2 blocks off, every line straight to the side began in it, so the bot found nowhere to step to, and the next cloud took it from 15.5 health to 7.5 (fixed; a unit test checks the spot, which the old code found none for; not yet in a live run). When it has just stepped for one it saw, it doesn't step again for the phase change read after it (a bench bot stepped twice for one fireball; not yet in a live run). At 10 health or less it backs off 24 blocks from the fountain, eats, waits for its health to come back and goes in again; it stops to report only when it can't heal (nothing to eat). Called on the End's arrival platform, or up a tower of its own, it gets off it first as `destroyCrystals` does, then waits up to 5 s for the dragon to come in sight before it reports it gone (a late-chain bot's first call there ended in 0.2 s with "the dragon is gone (dead?)"). |

In the Nether the bot keeps away from lava: the pathfinder charges a lot for any step next to lava
(knock-back or a fireball there is death, with everything carried), the bot doesn't jump for
critical hits near lava or an edge, and it does not chase a blaze or ghast hovering over lava, the
void or a long drop: it steps to the firm spot nearest under it, keeps its shield raised and facing it
(a raised shield takes a blaze's fireballs, fire and all) and lowers it only to swing and to walk. With a bow or
snowballs and the flyer out of reach and out of sight (no clear line from its eye to the flyer's upper body or middle), it
steps instead to the nearest firm spot within 6 blocks from which the flyer is in sight, as a player steps along a wall,
and shoots from there (with no such spot it steps under the flyer as before). Side run 11's bot, at a fortress with a bow and 32 arrows, stood twice 8 s by a blaze 4 to 5.5
blocks off behind the fortress's walls with no shot and no step, until the fight gave up. In the `blaze-behind-wall`
check (a blaze that has just hit the bot, hanging over a drop behind a nether-brick wall, with no floor under it) the
code before stood 25 s without a shot or a step in 2 runs of 2. Now the bot steps 4 blocks along the wall, past its end,
and kills the blaze in 6.9 to 8.4 s with 3 or 4 arrows, 5 runs of 5. A floor a few blocks down (a spawner room below the stairs) doesn't count as a drop:
it follows the blaze down to it. With nothing to shoot (no bow and arrows, no snowballs), blazes all past sword reach (over 3.5 blocks off) that it has no firm spot within reach of (none from which a blaze's middle is within 3.5 blocks of its eyes, as over the lava sea off its own bridge) it neither fights nor runs from, and goes on with what it was doing, as a player walks on: the fight only stood in their fire with no hit to give and broke off after 3.5 s ("out of reach with nothing to shoot it with"), and a run from two of them ("2 hostile mobs") took it back along its bridge, each cutting the call short. The hide reflex still walls in from three blazes, two under 14 health or one at 12 or less, the flee still runs at low health, and a blaze within 3.5 blocks, or one it can stand within reach of, it fights as before. In the `sea-stop` check with one blaze over the sea and only a sword, the rails alone were across in 2 runs of 3, with six calls cut short in all by sword fights with a blaze that had hit it, four of them with the blaze 10 to 16 blocks off (the third run got 22 blocks on in its 6 calls); with this as well, 3 of 3, one call cut short so, by a blaze it found a spot within reach of. The blaze scenarios `tower-blaze`, `blaze-in-walls`, `wither-and-blaze`, `blaze-out-of-reach`, `blaze-behind-wall` and `blaze-pair-close` passed on the new code, 6 of 6, and a unit test holds the choice: a blaze over the lava off a one-wide bridge, or two, with a sword only, no fight and no run; one over the bridge, within 3.5 blocks, or with snowballs or a bow and arrows, a fight; at 6 health, a run. A fight that starts on a bridge or by
lava starts with a step back onto firm ground. In any dimension no walk ends in a cell that lava is about
to run into: one with a lava source straight beside the feet or the head, or lava over the head. The
step costs see only the cells a move passes through, so a drop could still land in one (recording 63,
see `makeObsidian(n)`). Against three blazes, or one with health down, it
doesn't run (in the open they just keep shooting): it digs into a covered hole, heals, and comes out
to fight on. Its tunnels put no torches near a mob spawner, which only works in the dark.

It doesn't look endermen in the eye. The pathfinder walks with the head level, which now and then
lines up with the eyes of an enderman 20 to 40 blocks away and turns it hostile; any look that would
meet an enderman's eyes is tipped down a little instead, as players look at the ground when they walk
in the End (`src/bot/gaze.ts`), except when `huntEndermen` stares at one on purpose (`stareAt`). A
probe checked that a stare works: from the floor of a warped forest none of 19 endermen within 40
blocks had a clear line to the bot (the trees are in the way), so the hunt stares only at one in
plain view; from open ground the one stared at turned angry and came within a block in 1 to 5 s.
Shots at end crystals take the lob over a pillar's edge when the
flat shot would hit the pillar.

`mineBlock` also mines like a player: once it has broken a block, the next one it takes is one next
to it, so a vein of ore or a tree comes out whole instead of a block here and a block there, and when
it fells a tree it plants a sapling of the same kind where the trunk stood (if it has one).

Piglins: `barterWithPiglins(ingots)` trades gold as a player does (`src/skills/barter.ts`). In the
Nether, with a piece of gold armour on (piglins go for a player wearing none), it walks up to an
adult piglin it can see, holds out a gold ingot and uses it on the piglin, one ingot to one piglin at
a time, and picks up what the piglins throw back once they have looked their ingot over (about six
seconds). Babies (they take gold and give nothing back), piglin brutes (they never trade) and piglins
holding gold already are passed over, and none is ever hit. A piglin it cannot get to is left be for
5 minutes. What comes back, by the 26.1 server's own barter table, per ingot: ender pearls 2.1% of
the time (2 to 4), string 4.3% (3 to 9), a fire resistance potion 1.7% and a splash one 1.7%,
spectral arrows 8.5% (6 to 12), obsidian 8.5%, and crying obsidian, leather, soul sand, nether
bricks, fire charges, gravel and blackstone 8.5% each, among others. That is about one pearl for 16
ingots, some 190 ingots for the 12 pearls the eyes need, so hunting endermen stays the way to
pearls: the plans trade only gold carried spare (ingots carried while gold armour is worn) when an
adult piglin is in plain sight within 16 blocks, in the blaze-rod and ender-pearl stages, and the
prompt tells the model the same. No skill drinks a fire resistance potion yet. Breaking gold ore near
piglins turns every idle piglin within 16 blocks on the player, seen or not (the server's
`Block.playerWillDestroy` calls `PiglinAi.angerNearbyPiglins` with no sight check for gold ores, gold
blocks, gilded blackstone and chests). So the bot leaves those blocks be while a piglin is that
close: its walks go round them, its tunnels count one as a block in the way, `mineBlock` passes
them over and, when they are all it sees, says so at once rather than branch-mining for more, and a
last check on every dig turns one down (`src/bot/piglinGuard.ts`; fixed: since the code of 17
December 16:31; scenario `piglin-gold`, old 0 of 4, new 6 of 6; not yet in a live run).

### Ideas from Wurst

Some of the above follows ideas from the [Wurst](https://github.com/Wurst-Imperium/Wurst7) client's
feature list: AutoArmor (put on better armour), AutoDrop (drop junk), Criticals (here done the
legitimate way, by jumping), KillAura's swing timing, Tunneller, TreeBot and VeinMiner (whole trees
and veins), and AutoReconnect. Only the ideas: Wurst is GPL-3.0 and none of its code is used here.
Its movement and packet cheats (flight, no fall damage, speed, reach, X-ray rendering, timer) are
left out on purpose: a vanilla server kicks or rubber-bands a player for them, and the point is a
bot that plays like a person. Nor does it hit through walls, which a vanilla server lets pass: it checks
only the reach of a hit, so a test bot walked round a pen and killed two zombies through its side.
A swing now goes only where a player's could: some line from the bot's eyes to the mob's box (its
nearest point, three heights on its nearest side and its middle, the middle of its top, its corners)
must be clear of blocks, or the swing is held (`src/bot/hitSight.ts`, on every `bot.attack`; not the dragon, which is hit by its parts,
where the End code aims for itself; scenario `wall-hit`, old 0 of 2, new 3 of 3; not yet in a live run).
Kill aura's other parts (hitting all round without turning, past reach, through walls, faster than
a player clicks) are cheats of the same kind and are left out; the fight reflex picks its target,
turns to it and swings at a player's pace. [Baritone](https://github.com/cabaletta/baritone), the
pathfinding mod, is a Java client mod and cannot run inside a Mineflayer bot; the bot walks with
mineflayer-pathfinder, which does the same job in Node.

## Files

- `data/progress.json`: current milestone, completed milestones, turn count, world memory (places,
  notes, flags), and stats: LLM calls in total and per milestone, deaths with causes, usage-limit
  pauses with reset times. A custom `--goal` gets its own `progress-custom-*.json`.
- `data/logs/run-<time>.jsonl`: one line per turn with the snapshot, prompt size, model response,
  skills defined and called, result and durations, plus events (milestones, skills saved, deaths,
  pauses, run start and end).
- `skills/<name>.js` and `skills/library.json`: the learned skill library.

```
src/
  index.ts           CLI entry
  app.ts             wires config, provider, bot, viewer and agent
  config.ts          flags, .env, the ANTHROPIC_API_KEY guard
  agent/             loop, prompts, response parsing, world memory
  llm/               LLMProvider interface, Claude Agent SDK provider, usage-limit parsing, scripted provider
  sandbox/           static checks and loop instrumentation, vm runner (actions and learned skills), bot proxy
  skills/            base skills, skills for the later milestones, piglin bartering, registry, helpers,
                     learned skill library
  reflex/            reflexes: senses, behaviours, fall guard, death tracker
  bot/               bot creation, observation, inventory and gear helpers, crafting, under-water checks,
                     housekeeping (armour, junk), combat (critical hits, safe footing, stepping under
                     flyers, the shield), the dragon's breath, the last death spot, aiming shots, not
                     staring at endermen, fast block searches, unsticking mineflayer-pvp and the
                     pathfinder, keeping the pathfinder's blocks out of the cells the bot stands in,
                     putting back digs the server dropped, keeping off gold ore near piglins
  goals/             curriculum and milestone checks, progress store
  viewer/            prismarine-viewer with 26.1 → 1.21.4 translation, chase camera
  log/               console logger, JSONL turn log
scripts/
  setup-server.mjs   downloads and configures the server
  timelapse.ts       records a run as a timelapse video
  timelapse-page/    builds a web page for one recording (video, splits, numbers)
docs/                images for this README
test/unit/           sandbox, LLM provider, goals, skills, skill library, world memory, reflexes, camera, water,
                     housekeeping, aiming, gaze, block searches, combat watches, dropped digs, bartering
test/integration/    end-to-end runs, reflex scenarios, the curriculum walk, crafting and shooting checks
                     against a real server
```

## Testing

```bash
npm run typecheck
```

```bash
npm test
```

The unit tests cover the sandbox, response parsing, usage-limit detection and reset-time parsing,
the provider (against simulated SDK message streams), the API-key guard, all 23 milestone checks and
how one milestone implies others, `--until`, progress saving, crafting error messages, the walking
guard against mineflayer-pathfinder's empty paths, the reflexes' control lock and prompt notes, the
skill library (checks, saving only after a call works, loading the files back, search, the prompt
list, learned skills calling each other in the sandbox), world memory (portals, the stronghold,
the dragon's death, remember/recall), the viewer's chase camera (in a real prismarine world),
under-water detection (waterlogged blocks, impossible air readings), the watches that restart a
stalled mineflayer-pvp and clear a pathfinder dig that will never end, the scripted provider's
recovery rules, and the recordings' inventory (armour points, each item's picture from the viewer's
textures, the slots, wear, air and experience read from the bot).

An end-to-end run without Claude: the `scripted` provider answers every turn with fixed code for the
current milestone, which exercises the loop, the sandbox, the skills, the skill library and the
milestone checks on a real server without using any subscription usage. It has a plan for every
milestone, up to the dragon fight, built on the skills above, plus fixed rules for the common
failures (wrong tool, no lava in reach, a death with items to fetch back). It is a test driver, not
a strong player: it doesn't adapt the way a model can.

```bash
npm start -- --provider scripted --fresh --until water_bucket
```

The integration test does the same with a brand-new player per run and reports how many runs reached
the stone pickaxe (or the milestone given with `--until`), and per run how many skills were defined,
saved and called:

```bash
npm run test:integration -- --runs 3
```

```bash
npm run test:integration -- --runs 2 --until iron_pickaxe --max-turns 50
```

Options that send commands through the server console need the server to be started with its
console reading from `server/cmd.txt`:

- `--spread <blocks>`: start each run at a random spot within that distance of 0,0 instead of world
  spawn (`/spreadplayers`). In the Overworld the start becomes the player's spawn point (`/spawnpoint`),
  so a death respawns there, as at the world spawn of a new world.
- `--tp="x y z"`: start each run at one spot, to replay a hard start (use the `=` form; coordinates
  can be negative); with `--nether`, that spot in the Nether, to start two versions of the code at
  the same spot. A spot nobody has been to gets up to 40 s for its chunks to load (the server makes
  them first): with mineflayer's own 10 s, two ore bench runs and a torch check, each the first at a
  far spot, failed before their first turn.
- `--day` / `--night`: set the time to morning (as in a new world) or to midnight before each run.
- `--at=x,z`: centre the `--spread` on that spot instead of 0,0 (use the `=` form; coordinates can
  be negative).
- `--nether` / `--end`: start in the Nether (on the ground below y 110) or on the End island (on
  the ground below y 75, so not on a pillar's top beside its crystal). Before an End start, the
  arrows, snowballs and fireballs left in the middle of the island are taken away: an earlier test
  bot's arrows are saved in flight when the server stops and fly on once their chunk loads again,
  and one blew up a crystal 2 s after a bench bot got there, killing it at full health in iron
  armour.
- `--end-platform` (with `--end`): start where a player coming through an End portal arrives, on
  the obsidian platform the game makes at 100, 48, 0 (five by five, three blocks of air over it)
  instead of on the island, facing west towards it.
- `--dragon` (with `--end`): close the exit portal, take the dragon egg away, summon a new dragon
  (circling, as in a real fight), put an end crystal back on every pillar that lost its own, and
  clear the cobblestone and water earlier test bots left within 20 blocks of the fountain (one
  stood on its own blocks in the pit under the perch), to test the fight in a world whose dragon
  is dead.
- `--from <milestone>` with `--give "item n, item n, ..."`: start at a later milestone with the
  items for it, to test one stage at a time (for example `--nether --from blaze_rods --give
  "iron_sword, shield, cooked_beef 32"`).
- `--then "command; command"`: server commands once the bot is in place, `@s` standing for its name
  (to start hungry or hurt, or to build round it); `--before "command; command"`: the same before it
  is moved, to build the spot `--tp` takes it to (forceload that spot first: a fill where no chunk
  is loaded fails).

The torches stage on side run 16's hillside, with no coal in plain sight, and its kit (a run passes
when it has 8 torches within 8 turns):

```bash
npm run test:integration -- --runs 1 "--tp=-4099839.5 82 5299874.5" --day --from torches --until torches --max-turns 8 --give "oak_planks 3, cooked_beef 3, oak_log 3, stick 3, furnace, crafting_table, stone_sword, stone_pickaxe, wooden_pickaxe"
```

The iron pickaxe stage inside a block of stone with nothing to burn (`--before` sends server
commands before the bot is moved, here to build the block; a run passes when it has the pickaxe within
6 turns):

```bash
npm run test:integration -- --runs 1 "--tp=7200.5 160 7200.5" --day --from iron_pickaxe --until iron_pickaxe --max-turns 6 --give "raw_iron 3, oak_planks 2, stone_pickaxe, stone_sword, furnace, crafting_table, cooked_beef 4" --before "forceload add 7176 7176 7224 7224; fill 7186 154 7186 7214 172 7214 stone; fill 7200 160 7200 7200 161 7200 air; setblock 7209 160 7201 coal_ore; setblock 7212 160 7201 coal_ore; setblock 7191 160 7199 coal_ore; setblock 7188 160 7199 coal_ore; setblock 7199 160 7209 coal_ore; setblock 7199 160 7212 coal_ore; setblock 7201 160 7191 coal_ore; setblock 7201 160 7188 coal_ore"
```

The ore bench runs the diamond pickaxe stage at three spots of one world of the seed (the same copy
for each run), (780, 90, −4), (730, 63, 486) and (−319, 100, 409), 16 turns each, with two iron pickaxes, an iron sword,
chestplate and shield, a bow and 32 arrows, a crafting table and a furnace, 16 oak logs, 32 torches,
16 cooked beef, a water bucket and 64 cobblestone (with no bow the turns went on making one: the bow
and arrows milestone comes before the diamonds). On the code of 17 December 01:09, which still dug to
ore it found through the rock, all three made the diamond pickaxe, in 8, 5 and 7 turns (5, 5 and 7 LLM
calls). On the code of 17 December 06:19, which mines only ore in plain sight and branch-mines for the
rest, two of three did, in 14 and 11 turns (14 and 9 LLM calls). At the first spot it dug down to y
−46, stopped there for the deep dark's sculk 9 blocks off, and branch-mined 169 blocks west at that
depth in its last 11 turns (two of them making a stone pickaxe for the plain rock) with no diamond
showing in the walls. One run at each spot: mining only what a player could see cost about twice the
turns here, and one spot in three.

```bash
npm run test:integration -- --runs 1 "--tp=780.5 90 -3.5" --day --from diamond_pickaxe --until diamond_pickaxe --max-turns 16 --give "iron_pickaxe 2, iron_sword, iron_chestplate, shield, bow, arrow 32, crafting_table, furnace, oak_log 16, torch 32, cooked_beef 16, water_bucket, cobblestone 64"
```

Options that don't need the console: `--no-reflexes` to compare runs without the reflex layer, and
`--pause-at <n>` to make the n-th model call hit a fake usage limit that resets `--pause-secs` later
(default 30, plus the agent's minute of slack), to watch the bot dig in and come back out.

Start the server like this for those options:

```bash
cd server && : > cmd.txt && tail -n0 -f cmd.txt | java -Xmx2G -jar server.jar nogui
```

```bash
npm run test:integration -- --runs 5 --spread 2000
```

The dragon fight from where a player arrives in the End, with a kit for it:

```bash
npm run test:integration -- --runs 1 --end --end-platform --dragon --from ender_dragon --until ender_dragon --give "diamond_pickaxe, iron_sword, bow, arrow 64, cobblestone 64, cooked_beef 32"
```

The reflex scenarios need the console pipe too. They build an arena in the sky at x/z 5000
(y 200: a thick dirt-on-stone platform with a lava pit and a deep pool), connect one bot, and for
each scenario set the scene with commands and check what the reflexes did: a zombie while code is
running, three zombies with a sword, two without, a creeper, low health, boxed into a pocket with
zombies outside, sealed in where two zombies can't get at it (one flee, then left alone), an angry polar bear with no
weapon, a skeleton shooting at the
bot when it has no weapon, a mob no hit lands on, a spider by day, hunger,
starvation while code runs, a dip in lava, idling and drowning in deep water, a flooded cave whose
only air is a pocket 12 blocks off, drowning with the
head in a waterlogged dripleaf stem (as in lush caves), falls with and
without a water bucket, a death, hiding at low health (on a pillar from two zombies, in a hole
from a skeleton, walled in on a nether-brick bridge with three blazes around, up a pillar in a
block-for-block copy of the cave recording 45 died in), a creeper met with a shield (on open ground
and at the end of a dead-end tunnel), one with only a stone sword in that dead end, one that stands
off and never comes, a creeper with a zombie that keeps up, a bucket to fill at the end of a flooded
passage, and a usage-limit
pause next to zombies and a skeleton. Mob
spawning and the day/night cycle are switched off while they run and back on at the end.

```bash
npm run test:reflexes
```

```bash
npm run test:reflexes -- --only creeper-flee,lava-escape
```

The curriculum test walks all 25 milestones in a few minutes. Nobody can script the whole game, so a
stand-in for the model sets up each stage with server commands (items, blocks, teleports) and checks,
turn by turn, that the real agent loop reports the milestone it should: milestones that complete
together, the ones a later one implies, and gear put to use without being asked (a chestplate and a
shield carried are put on). Where the late-game skills matter, the real ones run: `fillBucket` fills a bucket,
`useItemOn` lights an obsidian frame with flint and steel and puts the last eye into an End portal
frame, `craftItem` makes blaze powder and eyes of ender, `sleepInBed` sleeps at midnight, and
`throwEnderEye`'s direction is compared with the server's `/locate`. The bot walks through a real
nether portal (world memory must save both ends) and a real End portal; the dragon is killed with
`/kill`, and the open exit portal must complete the last milestone. It builds a platform in the sky at
x/z 6000 and **kills the world's Ender Dragon**, so use a test world.

```bash
npm run test:curriculum
```

The crafting check makes a wooden pickaxe from a mixed inventory on a platform at x/z 5100: two oak
planks and a dark oak log (one kind of planks per recipe, so it makes dark oak ones), two oak planks
and an oak log, and two logs and nothing else. A fourth case smelts two raw iron with a furnace from
the inventory and checks that the furnace comes back into the inventory afterwards.

```bash
npm run test:crafting
```

Two more cases make a bed with no crafting table nearby: with wood for both the table and the bed's
three planks it makes both; with wood for only one it keeps the wood and says to mine a log (a run
made the table from the bed's planks and was left with one at the table).

The last case makes four oak planks from a stack of eight logs with the other 35 slots full of dirt.
Recording 41's bot, its bag full, failed so ("Crafting oak_planks produced nothing"): the planks had
no slot to go to. The craft now makes a slot first, as the mining skills do. The case failed 2 of 2
on the code before and passed 2 of 2 after; all 14 cases then passed. One case runs on its own with
`npm run test:crafting -- --case "full bag"`.

A case added later makes 8 arrows from 2 feathers, 8 flint, 3 planks and a carried table with none
nearby (recording 44's bag in the Nether): it passed, and the five cases with "table" in their names
ran again and passed.

Another opens a furnace beside the platform, leaves it open, and crafts planks in the inventory's own
grid. While the server has a container open it ignores every click in the player's inventory:
recording 45 failed `makeIronArmor` three turns running on "The server did not answer a click on
slot 18 (window 0)", and crafted again only once it had walked 28 blocks off, which is when the
server shuts a container left open. A click in the inventory now closes any window still open first,
and one that gets no answer closes whatever the server may have open and is tried once more; each
action also starts by closing a window the last one left open. The case failed 2 of 2 on the code
before, with that same message, and passed 2 of 2 after: `npm run test:crafting -- --case "furnace
left open"`.

Recording 46's bot put 9 raw mutton in a furnace with nothing to burn and went off to mine coal; the
mutton came back out only because its next smelt, of chicken, took them out first. `smeltItem` now
looks for fuel before anything goes in. The case "nothing to burn: the meat stays in the bag" (a
furnace and 9 raw mutton, no fuel) left the mutton in the furnace in 3 runs of 3 on the code before,
and kept it in the bag in 3 of 3 after, with the other 16 cases passing.

Side run 15's bot, deep down with a full bag and a stack on the cursor (how it got there its log does
not show), failed four turns in three seconds on "Inventory is full; cannot put the held item back",
until a climb used up blocks and made room. A stack on the cursor now goes back onto a stack of its
kind with room, or into an empty slot; with neither, a stack of junk is thrown out to make a slot,
and with no junk the cursor stack itself is thrown out of the window, as mineflayer's own put-back
does. The two cursor cases put one of the bag's stacks on the cursor and fill the slot it left again,
then make four oak planks from the bag's one log. With the rest of the bag dirt, the code before
passed too (the skill made room by throwing dirt out first). With the rest raw iron it failed 2 of 2
("no free slot in the bag for it, and nothing to drop as junk": the stack stayed on the cursor and a
click on the log's slot swapped them), and the new code passed 3 of 3, the 64 raw iron on the cursor
thrown out (fixed: since the code of 17 December 04:16; scenario `crafting --case cursor`, old 0 of
2, new 3 of 3; not yet in a live run). All 22 cases then ran on the new code and 21 passed; in "a big
batch in three furnaces at once" the server refused to place the second furnace, a miss seen in that
case before, and one furnace smelted 5 of the 11.

```bash
npm run test:crafting -- --case cursor
```

The sightings check builds a road 120 blocks long in the sky at z 5500 with three sheep held still at
the far end, shows them to the bot, moves it to the near end and calls `goToSeen('wool')`. A cow shut
in a stone box beside the road is sent by the server but can't be seen, and the check fails if the
bot remembers it. On the code before the plain-sight rule the bot remembered it in 4 runs of 4; after
it, in none of 4, and every run walked back to the sheep. (The first run on each server, before the
check waited for the animals to load, saw nothing at all.)

```bash
npm run test:sightings
```

The full-bag check shuts the bot in a box of stone in the sky at x/z 5400 with every slot taken by
things a player keeps (129 cobblestone and 33 others), andesite two blocks deep in front of it and two
gravel behind that, and calls `mineBlock('gravel', 2)`. That is recording 46's flint stop: making room
threw out the few cobblestone over what is kept, a slot each time, and the stone dug on the way filled
it again. A bag with fewer than 2 free slots now gives up a stack of the bulk (cobblestone over 64,
cobbled deepslate over 32, all the dirt) while keeping what is being mined and what it drops; flint
counts as gravel mined, and falling gravel is waited for before the next search. On the code before,
the check failed 3 runs of 3 ("No gravel within 48 blocks that the bot could reach"); after, it mined
2 of 2 in 3 of 3. Later it failed again, on the code of today and of a day before (4 runs of 4): the
stone dug on the way filled the room made, collectBlock gave up on the first gravel ("There are no
defined chest locations!", its words for a bag with no empty slot), and that place was given up on
with the gravel over it fallen into it; the bot walked off to gravel 45 blocks away and ran out of
time. Now a full bag at the pickup makes room again and goes back to the same block (twice at most):
2 of 2 in 2 runs of 2, in 27 s.

```bash
npm run test:full-bag
```

Recording 76's bot, its stone pickaxe just worn out at the foot of a netherrack shaft with no slot
free and 204 netherrack in its bag, could not make the sticks for the next pickaxe: "no free slot in
the bag for it, and nothing to drop as junk". The junk hole needs its two blocks dug, and with no
pickaxe it dug none of the netherrack. It now digs by hand a block that needs a pickaxe to drop if it
is quick to break all the same (netherrack, 2 s by hand; not stone), the block lost as a player's
would be. And a stack still falling through the hole
when it was covered was pushed back up and picked up again (the server tells where a falling item is
only about once a second); the cover now waits, up to 2.5 s more, until every stack is down at the
bottom. The shaft case puts recording 76's bag on a bot at the foot of a 1x1 netherrack shaft in the
sky with no pickaxe, and has it make sticks and a stone pickaxe (fixed; scenario `full-bag --case
shaft`, old 0 of 2, new 7 of 7; in 1 of the first 4 new runs one of the 3 stacks came back up, 64
netherrack, and in the 3 runs since the wait none did; not yet in a live run).

```bash
npm run test:full-bag -- --case shaft
```

Recording 77's bot mined the gold for its gold helmet out of the deepslate by the bedrock, and then,
with no slot free, its golden helmet "produced nothing: no free slot in the bag for it, and nothing to
drop as junk" 10 times in 12 turns: no junk hole could be dug there, and in the pocket it had mined
out there was no room to throw a stack clear (one dropped near is picked straight back up). Now, with
nowhere to drop it, a junk stack (the smallest that a tight bag gives up) is thrown out of the crafting
table's window just before the result is taken, as a player at a table presses the drop key over one:
the stack can't be picked up for 2 s, and the result takes its slot before then. Dropped at the feet
before the table opened, it was back in the bag before the craft, and that passed 1 run of 3. The
pocket case puts recording 77's bag (all 36 slots taken, 6 gold ingots) on a bot in a cell two high in
a box of bedrock in the sky, a crafting table in its wall, iron armour and a shield worn, and crafts a
golden helmet (fixed; scenario `full-bag --case pocket`, old 0 of 2, new 3 of 3, each throwing out 3
leather; the shaft and gravel cases still pass on the new code, 1 of 1 each; not yet in a live run).

```bash
npm run test:full-bag -- --case pocket
```

Recording 46's bot lit a portal and then failed `enterPortal` 14 times in 12 minutes, each time
standing still for 20 s while the pathfinder made plans of 4 or 5 moves and dropped them. Why its
steps went nowhere there is not known: a fresh bot in a copy of that spot got in within 10 s each
time. The walk in now gives up after 12 s and the bot steps in by itself, without the pathfinder. The
portal-door check builds a doorway the pathfinder truly finds no way into, in a bedrock box at x/z
5800: a lit frame whose open side has a pit in front, dirt above the pit for the bot to stand on, and
water flowing down beside it, which the pathfinder will not dig next to. On the code before, the
bot dug the frame's top obsidian when the walk was tried again with slow digs allowed, the portal went
out, and it failed 3 runs of 3 ("waiting in the portal took longer than 15s"). Paths may no longer
break obsidian beside a lit portal; when the walk in fails, the bot clears a doorway on either side of
the portal itself, water beside it or not, and steps through it. After, the bot was in the Nether in
3 of 3, 9.1 to 9.5 s each.

```bash
npm run test:portal-door
```

Recording 73's bot burned to death after a walk's stop put it over the lava sea. The recentre-edge
check stands a bot on the edge of a basalt block at y 149 over x/z 5900, its middle 0.05 past the
edge over an open cell with lava 20 blocks down, sets a walk going along the basalt and stops and
drops it at once, as a walk is when its time runs out. It passes if the bot is still on its block 3 s
later. On the code before it was in the lava at 6 health, 2 runs of 2; now it stayed where it stood,
3 of 3.

```bash
npm run test:recentre-edge
```

The shaft-lip check builds recording 78's spot in a block of stone at x/z 8600: a tunnel with its
floor's top at y 100, a step one block down at x 8601, and a shaft one block wide at x 8602 open 25
blocks down past it. The bot is put in the air 1.5 blocks over the step, its middle 0.05 past the
step's far edge (over the shaft) and its feet still over the step; as it comes down, a walk is set
going and at once stopped and dropped, the full stop. It passes if the bot comes to rest on the
step. Fall damage is off, so a fall shows in its height. On the code before, the stop put it in the
middle of the shaft's cell and it went to the bottom, 2 runs of 2; now it came down on the step,
3 of 3 (and 3 of 3 again in a second run).

```bash
npm run test:shaft-lip
```

The sea-explore check puts a bot in the sea off the spawn on real terrain (seed 12345, at 29, 61, 22,
the nearest land about 70 blocks east), with string, logs and food, and explores at random, three
calls of 60 s at most. It passes once the bot is out of the water on dry ground, alive. On the code
before it was still in the water after three calls, 2 runs of 2 (one call moved 0 blocks, the way
going 11 or 12 blocks under water; the others 30 blocks each); now it was out on land after 2 calls,
69 or 70 blocks off, in 48 s, 3 runs of 3 (a first form that swam only out at sea, 2 of 2 in 3 calls).

```bash
npm run test:sea-explore
```

Recording 47's first tree: with the log 4 blocks over its head out of reach, the bot took the trunk
and leaves above it for rock, so it set out to climb out of a cave. With nothing to stand on it
tunnelled 4 blocks west three times, then went to the next tree. It lost only a few seconds, but it
was not what a player does. Logs, leaves and the like no longer count as rock overhead. The unit test
"under rock: a trunk and leaves overhead are not rock" fails on the code before and passes after.

Recording 47's food took 7:17, where recording 46's took 2:56. With no animals in sight, the bot
went for sheep it had seen across a lake. Its walks there went down into the water, 12 to 18 blocks
under water with no air on the way, or were refused for that. Five times the low-air reflex pulled
it out, and after 4½ minutes it explored elsewhere instead. The pathfinder has no move that jumps out
of water onto a bank, so with no blocks to bridge with it finds no way across a lake whose banks stand
over the water. A walk that fails with open water ahead now swims across at the surface, as a player
does: it looks across to a spot on the far bank no more than a block over the water, holds forward,
and holds jump to keep its head up and to climb out; then it walks on. A walk that takes the bot down
under such a lake stops at 16 air and swims instead.

The lake check builds a lake 24 blocks across and 6 deep in the sky at x/z 6200, with walls of bedrock
at its ends so there is no way round it. The bot carries recording 47's bag: sand, leaf litter, planks
and tools, nothing it builds with. On the code before, it went into the water at the near bank and
stopped there in 4 runs of 4 ("No path to the goal!", or 5 to 6 blocks of 62 with `travelTo`). After,
it swam the 23 blocks in 10.5 to 10.9 s with its air full and reached the target in 4 of 4 (`goTo` in
13 s, `travelTo` 40 blocks past the lake in 19 to 20 s).

```bash
npm run test:lake-swim -- --case goTo
npm run test:lake-swim -- --case travelTo
```

In a stronghold run of 15 December the bot, following the second eye's line from the bank of a lake
at (627, 1897), went 2 blocks into the water and down to y 60 before its walk was turned down as "12
blocks under water with no air on the way, too far to swim". The swim across found no surface to
swim at: it looked for one at most a block over the feet, and the surface was at 62. The tunnel then
stopped at the water and the leave-water reflex put the bot back on the bank, ten calls running, 4
minutes, until a walk went round by itself. The swim across now looks for the surface up to three
blocks over the feet, through water all the way up (a unit test), and `findStronghold`'s legs, when
water stopped both the walk and the tunnel and the leg moved under 4 blocks, cross as `travelTo`
does, once a call (`lineLeg`).

No check has made that stall happen again. The stronghold-lake check puts the bot on that bank in
the test world and walks two 64-block legs along the line: the code before passes as the code after
(old 2 of 2, new 3 of 3, 64 blocks in 26 to 30 s, no water in the way that stopped it). The lake-line
check builds a lake 22 long across a causeway 13 wide between bedrock walls at x/z 7600, y 150, with
no blocks to bridge with: 7 deep with sheer sides (`--lake deep`: old 2 of 2, new 3 of 3, each by
gotoGoal's own swim across after "No path to the goal!", 22 blocks in 9.9 to 10.6 s); 4 deep with a floor that steps down a block a cell
from each bank (`--lake shelf`: old 2 of 2, new 3 of 3, along the surface); and from that lake's
floor, 3 blocks in and 2 under the surface (`--start under`): old 2 of 2 in 37 to 39 s, walking out
along the floor (once out of time with 701 plans on the far side), new 3 of 3 in 25 to 26 s, each
time with its walk stopped as the route went under water and a swim across at the surface, 20 blocks
in 9.2 to 9.6 s, which the code before, looking for the surface from a block over the feet, would
not have found from there.

```bash
npm run test:stronghold-lake
npm run test:lake-line -- --lake deep
npm run test:lake-line
npm run test:lake-line -- --start under
```

A late-chain bot, 186 blocks from where its eyes' throws crossed, had walked down along the line
through caves to y 7 to 19, with 40 to 60 blocks of rock over it (a walk's own climb out of the
ground, before it sets off, is for 32 blocks or less). At y 18 the walk took it into a flooded cave;
the air reflex got it to air with its air bar empty, two hits down. In the next turn the walk was
turned down ("11 blocks under water") and the tunnel stopped at the water, and the leg swam for the
far shore as across a lake (`ashore`), up under the rock roof, away from the one pocket of air. The
reflex's way back to the air was 16 moves; sinking 6 blocks down it took about 11 s, and the bot
drowned with its 10 eyes of ender and its gear. Now each of `findStronghold`'s legs but the walk to
where an eye went down first climbs up to the open sky when the bot stands under rock in the
Overworld below y 56 (`lineLeg`, `surface`). Water met under rock is a flooded cave, with no lake to
swim across: the leg gets out of the water as the reflexes do (`leaveWater`: the way round the rock to
the nearest air, then up onto a bank; a walk found no way up out of deep water), back onto dry ground,
and climbs up out of the rock from there. And a swim to air dives as a player holds shift: sneak held
in water now pulls the bot down 0.04 blocks a tick more (about 3.7 blocks a second, against 0.5 sinking
with no key held), as the game's own client does and the physics the bot runs on does not
(`guardDive`), and the reflex's swim along its route dives while over a cell and above it (fixed;
scenarios below; not yet in a live run).

The cave-line check builds, at x/z 7800, stone from y 32 to 79 with grass on top, walled from the sea
round about: a dry tunnel at y 40 that ends over a flooded cave 15 long, 9 wide and 6 deep, roofed
with rock. It calls one 24-block leg east (`lineLeg` with `surface`) as two turns of 90 s, and passes
when the bot ends alive up on the grass, out of the water, having lost no health to the water. From
the tunnel: old 0 of 2 (both walked 49 to 50 blocks east still under the rock), new 4 of 4 (climbed
the 41 blocks first, then 49 to 50 blocks east on the grass). From the water, 4 down in the flooded
cave: old 0 of 2 (once swam 14 blocks across under the roof and lost 14 health to the water with its
air bar empty, once stayed in the water), new 3 of 3 (out and up the 41 blocks, then 25 east on the
grass, its air never under 11). The reflex scenario `flooded-dive` puts the bot near the top of a
roofed shaft of water 11 deep whose only air is a pocket at its foot, along a passage, 14 moves off:
old 0 of 2 (drowned both times on the slow way down), new 3 of 3 (its head out of the water in 5.0
to 5.3 s, no health lost).

```bash
npm run test:cave-line -- --start tunnel
npm run test:cave-line -- --start water
npm run test:reflexes -- --only flooded-dive
```

A late-chain bench run (from the eyes of ender to the dragon with a given kit, scripted, up to 150
turns) found its stronghold from a lake's edge, the portal room 48 blocks under it at (−570, 15,
−1685). Each `fillEndPortal` walked for the frames down through the water, and the air reflex took
it back up from y 57, 4 turns running; a rethink then sent it on 31 blocks, out of the frames'
64-block range, and it spent its last 116 turns exploring, 649 blocks off at the end, 22 of 25
milestones, no deaths. From the water over the frames, or 8 or more blocks over or under them,
`fillEndPortal` now goes by `travelTo`, which goes ashore, digs down from the shore and goes across
under the water's floor; out of range of the frames, the scripted plan goes back to the saved
"stronghold portal room", and the error says to (fixed; scenario `portal-lake --case middle`, old 0
of 2, new 5 of 5; not yet in a live run). The check builds, at x 30000, z −30000, a block of stone
with a lake 13 deep in it and, at y 15 under it, a room with an End portal of 12 empty frames, and
gives the bot a diamond pickaxe, a sword, cobblestone, food and 12 eyes of ender, on peaceful, by
day, with the reflexes on. It makes up to 5 calls of `fillEndPortal`, 60 s each, as the agent's
actions run, and passes when the portal is open, or the bot has gone through it (it fills the last
frame from inside the ring and drops into the End), and did not die. `--case middle` puts the bot
afloat over the middle of a lake 33 by 33: the code before was taken up for air at y 57 in each of
its 5 calls, as in the bench; the new code swam 18 blocks ashore, dug 47 blocks straight down there
and went across. `--case edge` ends the water a block short of over the portal (the bench's bot came
up for air on dry ground there): the code before dug down beside it and opened it too (old 1 of 1,
new 5 of 5). `fillEndPortal` found the ring's frames with mineflayer's `findBlocks`, which looks
through whole 16-block sections only out to 2 sections counted along the axes: with the bot a block
over the ring, it missed the 2 frames in the section diagonally below, and the bot was told "0 of 10
frames are still empty" with 2 still empty, one more turn. It now reads the ring block by block
round the nearest frame, and when the last eye drops the bot into the End it says so, where it had
said "12 of 12 frames are still empty and there are no eyes left" from the End's platform
(portal-lake, both cases, 2 of 2 runs, the middle case in 2 calls where each of the 3 runs before
had taken 3).

```bash
npm run test:portal-lake
npm run test:portal-lake -- --case middle
```

An eye of ender that drops lies where it comes to rest; the server first shows it in the air where
the eye hung. The eye-pickup check puts the bot on a stone floor 41 by 41 at y 150 over x/z 7300
with 3 eyes and has it throw them one by one, 30 s each, walking back to the middle between throws.
On the code before, 2 of the 6 eyes that dropped were picked up (old 0 of 2: "No path to the goal!"
to the spot in the air); after, 8 of 8 (new 3 of 3). `--water` makes the floor's south-east part,
where the eyes come down, a pool 18 by 18 and 4 deep, and `--ice` ices it over but for a hole 5 by 5
where they come down, as the frozen lake where a stronghold run's bot lost an eye: both pass on the
code before the swim out as after (pool: old 3 of 3 eyes, new 3 of 3; ice: old 2 of 2, new 3 of 3),
the walk getting there each time. `--deep` makes the whole floor a sea 41 by 41 and 12 deep, with
the bot afloat in its middle, as the late-chain bots threw their first eye: each eye sinks 10 to 11
blocks and comes up again in about 20 s. The code before swam over it and gave up after 4 s with no
headway (old 0 of 2 runs, 0 of 4 eyes); waiting over it while it moves, the bot picks up each one as
it comes up (new 3 of 3 runs, 8 of 8 eyes). The plain floor and `--water` pass after the change as before (plain: 2 of 2 eyes; `--water`: 2 of 2).
`--dolphins N`, with `--deep`, puts N dolphins round each eye as soon as it has dropped, 2 blocks
off it (summoned with `CanPickUpLoot`, as one born in the sea), and counts each time a mob takes an
item and each death of the bot; it passes as `--deep` does, with no death. A dolphin takes an eye
lying in water and tosses it on a while later, and four of them hand it on between them. The code
before picked up 1 of the 5 eyes that dropped in 2 runs, and said each of the 4 it lost was picked
up (old 0 of 2); following the eye from one dolphin to the next, and saying so when one keeps it,
2 of 4 in 2 runs (new 0 of 2: every eye is needed to pass).

```bash
npm run test:eye-pickup
npm run test:eye-pickup -- --water
npm run test:eye-pickup -- --ice
npm run test:eye-pickup -- --deep
npm run test:eye-pickup -- --deep --dolphins 4
```

The effects-death check gives the bot the wither effect for 60 s on a stone floor at y 150 over x/z
7300 (its spawn point set there too), kills it with `/kill`, and passes when, 3 s after the
respawn, the reflexes count no withering to come and no effect is left on the bot's entity. The
code before kept the effect (old 0 of 2: 30 points of withering still to come after the respawn, as
before the death); the bot now clears its effects when it dies (new 3 of 3). See Starting over after
a death.

```bash
npm run test:effects-death
```

Recording 72's portal back from the Nether was under the sea: at y -53, over 100 blocks under the
sea floor, with 11 blocks of water over the floor. Come out of it, the bot climbed up into the sea,
swam up and went ashore for food and arrows. It set off back at 2:09:51 (recording time) and its first
leg took it out over the water. From then on its walks there were refused as going 11 to 24 blocks
under water with no air on the way, and its tunnels stopped at water. For 17 minutes (to 2:26:52,
45 turns) it got no closer: 15 of 18 `travelTo` calls moved 0 to 5 blocks, the low-air reflex pulled
it up 12 times, and `explore`, a hunt for food (with nowhere to set a furnace down) and the stone it went for all
failed in the water. It got
out only when it drifted ashore 26 blocks from the portal, dug down from there and went through it
at 2:31:50. Now `travelTo`, when a leg meets water or the bot is afloat 24 or more blocks over the
place, first goes ashore, as a player does. It picks the dry ground nearest the place, or nearest a
point 48 blocks on toward it when the place is far, walks there if it can, and otherwise swims there
at the surface. From there it digs down when the place is far below. `toDryLand` now also swims at the
surface first when the sky is over the water: its walk went down along the bottom, and in the check
below a bot 30 blocks out drowned on it. And a bank whose top is a block over the water is one a
player gets out over with a jump, but the bot's physics lifts it 0.9 of the 1.1 blocks and it falls
back. A swim that makes no headway against such a bank for 1.5 s now cuts a step into the bank from
the water and climbs out there (twice at most, and never into bedrock or anything harder than stone).

The sea-portal check builds a sea in the sky at x/z 8400, 60 blocks across and 10 deep, with land a
block over the water on both sides and bedrock walls all round, so there is no way round it. The
place is a pocket in the stone 60 blocks under the far side's water, 16 blocks in from its shore. The
bot starts on the near shore with an iron pickaxe, 32 cobblestone and food, and has 6 `travelTo` calls
of 55 s to get within 4 blocks of the place. On the code before it failed both runs. In one it stood
in the water over the place for all 6 calls, building down a block at a time. In the other it drowned
in its first call, its `toDryLand` diving along the bottom back toward the near shore. With the shore
step but no cut step, it swam the 60 blocks and then bobbed at the far bank's foot until its calls ran
out. Now it swims over, cuts a step, digs down 61 blocks from the shore and tunnels to the place in 2
calls (90 s), with no damage (fixed: water on the way to a place far below; scenario old 0 of 2, new 3
of 3). The `lake-swim` cases (13.2 s and 19.6 s) and both `river-column` cases still pass on it.

```bash
npm run test:sea-portal
```

Recording 47 spent two calls, 57 s each, on one pool down in the rock at y 55 before it filled its
bucket elsewhere in 5 s: 2 walks of 15 s to sources side by side, then 4 more to the next 4 sources
of the same pool, each ending "took longer than 15s". A pool that a walk found no way to is now that
whole pool: the sources within 4 blocks of it are marked out of reach for the next tries, and one
call walks to at most 2 pools. The bucket check builds a platform in the sky at x/z 6600 with a wall
of bedrock across it and through it, a pool of 9 sources behind the wall and a pool of 2 in the open
on the other side. On the code before, the bot tried the walled pool 4 times and gave up ("Could not
fill the bucket", 3 runs of 3). After, it filled the bucket from the open pool in 5.9 to 8.7 s, 3 of 3.

Those failures each ended "standing", and so did every other walk that timed out: the note was taken
after the walk had been stopped. It now says what the bot was doing before the stop (on its way,
digging, placing a block) and how far it got from where it set out.

```bash
npm run test:bucket-pool
```

The far-bucket check is recording 73's mountainside, where each 15 s walk to water 30 to 60 blocks
off ran out of time on the way and the water was passed over. At x/z 6700, y 150, a stone causeway 5
wide and 55 long in the air, the bot at its west end with a wooden pickaxe and one water source
sunk in it 46 blocks east; across the way, every 9 blocks, four walls of deepslate 5 high that
stick out 4 blocks past its sides, so no walk gets there in 15 s. It has two calls of 60 s, as two
turns. On the code before the walk-on, the first call threw "Could not fill the bucket ... Walking
there took longer than 15s" (0 of 2); after, the first call filled the bucket in 28 s (3 of 3).

```bash
npm run test:bucket-far
```

The far-lava check (`test/integration/lava-far.ts`) is recording 85's obsidian stretch. With
`--at x,y,z` it builds nothing: it loads the ground 64 blocks round that spot, carves the bot a cell
there and gives it a diamond pickaxe, a bucket, food and torches, then calls `fetchLava` up to three
times, 60 s each, as turns. It passes when the bucket is full, the bot never stood in lava, and no
call gave up on the lava first ("No lava to fill the bucket with"), which is what sent recording 85
tunnelling off. Run on the same seed with the two region files round the spot deleted first, so the
server makes the ground again as it was: where the bot stood at 45:35 (−507, −53, 877), the code of 16
December 16:19 threw in its first call exactly what the recording's did ("No lava to fill the bucket
with ((-540, -55, 885): Took to long to decide path to goal!; …)") and filled it in its second,
twice (0 of 2); the new code dug towards that lava in its first call and filled the bucket in its
second, twice (2 of 2). Where it stood at 47:23 (−503, −54, 914), lava 19 blocks off, both filled it in
their first call, twice each, so that spot did not bring it back. Without `--at` the check builds its
own ground at x/z 8300, y −54: deepslate 97 blocks across and 17 high with a pool of lava `--dist`
blocks (30) east; there both codes filled the bucket in their first call, 3 of 3, since a walk
through plain deepslate ends in the walk's own errors and not in the search's. `--think ms` sets how
long the pathfinder may search.

```bash
npm run test:lava-far
```

```bash
npm run test:lava-far -- --at=-507,-53,877
```

The deep-water check (`test/integration/water-deep.ts`) is recording 85's water bucket: it puts the
bot at `--at` (by default −620, 103, 734, where that bot stood at 23:42), loads the ground 64 blocks
round, carves it a cell and gives it an iron pickaxe, a bucket, cobblestone and food, then calls
`fillBucket('water')` up to three times as turns. It passes with a water bucket at the end. Run on
the same seed with the region files there deleted first, so the ground is as the server first made
it: at the default spot (the nearest water 41 blocks off and 36 down, none of the five sources within
48 open to the sky) the code of 16 December 16:19 threw what the recording's bot did, the search out
of time for both pools and then "The water within 48 blocks could not be reached", twice (0 of 2); the
new code was 12 and 19 blocks nearer in short walks when its first call ran out, and filled the
bucket in its second, twice (2 of 2). At the recording's next spot (−685, 94, 820), where its bot had
three calls end in the same error, both codes filled the bucket in their first call, so that spot
did not bring it back. `--think ms` sets how long the pathfinder may search.

```bash
npm run test:water-deep
```

Recording 49 filled its water bucket standing in a swamp pool and drowned in it 2 min 13 s later,
19:05 into the run, losing its iron sword, pickaxe and chestplate, shield, water bucket and bed. It
was under a lip of mud 2 blocks thick that lay right on the water, with no air under it. The
leave-water reflex went for the nearest banks, the two over the lip, 4 blocks over the bot's feet:
it scrambled at the lip's underside and dug steps into it, and got nowhere. The surface reflex
came again and again and got it no further than under the lip; within 45 s its health was down to
2. A low mud bank 8 blocks north, a block over the water, came third in the list and was never
tried. Now banks at most 2 blocks over the water's top come first. A scramble at a bank stops
once the head is under water with 8 air or less, and the bot comes up for air; coming up under a
roof, it swims out from under it before it jumps for air. Mud and soul sand are 14/16 high: a bot
standing on them now counts as out of the water, and the scramble no longer jumps there. Before, it
kept jumping on the low bank, so it never counted as standing on it, and it went on to the next
bank.

The swamp-lip reflex scenario rebuilds the spot block for block (17 by 13 by 21 blocks, dumped from
a server that had never loaded the area, so as the seed made it) inside a stone box in the sky. It
gives the bot an iron pickaxe and puts it, idle, where it drowned. On the code before it drowned 3
runs of 3, as in the recording ("surface took longer than 30s"). With the new bank order and the air
guard it got out 6 runs of 6, after 28 to 30 s, its air never under 19: it was on the low mud bank
within about 10 s, but was not counted as out and went on to try the other banks. With the mud
fixes it was out in 12, 13 and 19 s, its air never under 20, 3 runs of 3. The mud-overhang
scenario, a plainer pool with a mud lip 2 blocks deep, passed on the code before too (3 of 3, out
by dug steps in 14 to 15 s) and passes after (12 to 13 s); it is kept as a check. The other 16
water scenarios passed 16 of 16, twice.

```bash
npm run test:reflexes -- --only swamp-lip,mud-overhang
```

Recording 48 lost its water bucket casting obsidian: gravel fell into the cup between the lava and the
water ("did not set to obsidian (gravel)"), and the water went under it. A cup is no longer dug under
gravel or sand: nothing that falls may sit over the notch. The findMould unit test digs a pocket in
rock with four walls to cut a cup into: with gravel or sand two over the notch on three sides, the
fourth is chosen (the code before chose the first side, under the gravel); gravel just over the notch
with rock above it is dug out with the notch and is fine; with all four covered there is no cup.

With an empty bucket, the bot then swam for water 8 blocks into a flooded passage in 15 turns
running. Each time the surface reflex called the action off at air 11 or 12 ("8 blocks of swimming
from the nearest air"), so fillBucket never saw the walk fail and never marked the pool. The walk to
a source now stops while the head is under water and the air is down to 15, with breath to get back:
it scoops any source in reach from there (untested: none is in reach in the scenario below), and if
there is none it leaves that pool be (the sources round it are marked out of reach), as it does a
pool a walk found no way to. The bucket-dive reflex scenario, 20 blocks up in bedrock and far from
the arena's own pool: a dry room, a passage 9 blocks long and 2 high full of kelp (water to swim in,
which a bucket can neither take nor see through), and a sealed pool at its end, the only water
within 48 blocks. Two calls of fillBucket, each an action the reflexes can interrupt. On the code
before, every call swam in 8 or 9 blocks and was called off at air 12 or 13, as in recording 48 (6
calls in 3 runs). After, the first call turned back 4 blocks in at air 15 or 16, with no interrupt,
and the second did not go in ("could not be reached; explore to find more"), 3 runs of 3.

```bash
npm run test:reflexes -- --only bucket-dive
```

Recording 47 came into the Nether with a fortress in sight, and within 14 s its first walk to the
blaze spawner had tunnelled out through the side of the portal it came in by: the portal went out
and the obsidian went into its bag. The pathfinder keeps its walks off a lit portal's frame, but the
bot's own tunnelling (on to a spawner, along a Nether search) did not ask that. Ten minutes later,
out of food, it walked back to where it had come in, found no portal there, and walked there again,
turn after turn, for 12 minutes, until stopped. Two fixes. A block of a lit portal's frame is no
longer dug by any of the bot's own digs. And `enterPortal()` lights a portal that has gone out, as a
player does with the flint and steel kept for it: a 2 by 3 frame within 12 blocks with up to 2
obsidian short (put back from the bag) is lit again, then entered (also `relightPortal()`). A
ghast's fireball puts a portal out too, its frame left whole. The portal check builds a frame in the
sky at x/z 6900, lights it with fire and puts it out, one side block taken away (`dug`, the bot
carrying it) or the portal blocks only (`blast`). On the code before, `enterPortal()` threw "No
portal within 32 blocks" in 4 runs of 4; after, the bot put the block back where one was missing,
lit the frame and went through to the Nether in 7.8 to 8.1 s, 6 runs of 6.

The same recording, back at its dead portal in the Nether, was sent to "climb to the surface" four
times over: the scripted rules took the bot to be in the Overworld whenever "(overworld" stood
anywhere in what it was shown, and the memory lists the portal there as "nether portal
(overworld)". They now read the dimension from the bot's position line.

Recording 61's bot built its frame deep down by the lava, then found no flint and steel in the bag
to light it ("Invalid item object in equip"), though one was in its inventory a turn later (counted
there, on the cursor or in the off hand, it can be missing from the bag alone for a moment). Every
turn after that, `buildNetherPortal()` threw "A portal frame needs 10 obsidian (have 0)" in a second,
2 blocks from the frame it had built: 390 turns in 5 minutes, until the run was stopped. A frame up
and out within 12 blocks is now lit (`relightPortal()`) before any count of obsidian, and the flint and
steel is looked for in the bag, the off hand and on the cursor, a second at most, before the lighting
gives up; `makeFlintAndSteel()` checks it has one after the craft. The `unlit` case builds the frame
and never lights it, then calls `buildNetherPortal()` with no obsidian: on the code before it threw
"needs 10 obsidian"; now it lights the frame (0.2 s). `dug` and `blast` still pass.

Recording 82's bot built its frame 55 blocks down by the lava it had cast its obsidian from, and it
did not light: two gravel had fallen onto the frame's inside bottom (read from the world's saved
region files afterwards). `buildNetherPortal()` threw "A portal frame needs 10 obsidian (have 0)"
272 times in the next 364 turns, in a second each, until the run was stopped 5 minutes later: a
frame with anything but air inside was not one to light again. Gravel or sand fallen into a frame
is now dug out before it is lit, lowest first, once nothing is falling over it any more, and a
frame with up to 3 of them inside counts as one to light again (`relightPortal()` digs them out).
The `gravel` case is `unlit` with two gravel on the frame's inside bottom (fixed: old 0 of 2, "needs
10 obsidian" as in the recording, new 3 of 3, lit in 2.0 to 2.4 s; `unlit` and `dug` still pass).

```bash
npm run test:portal-relight -- --case dug
npm run test:portal-relight -- --case blast
npm run test:portal-relight -- --case unlit
npm run test:portal-relight -- --case gravel
```

Recording 47 set off back through the portal for food with 11 raw chicken, a furnace and 7 coal in
its bag. Out of cooked food in the Nether, with raw meat, a furnace and fuel, the bot now cooks up to
4 of the meat where it stands and picks the furnace up again, as a player puts a furnace down
anywhere; only without them does it go back through the portal. Blaze rods are no longer burnt on
`'auto'` fuel: with no coal and too few planks for the batch, a rod would have gone in first, as it
cooks 12 items (the fuel unit test picks the planks now, the rod before). The Nether cooking check
starts the bot in the Nether hungry and hurt (`--then` sends server commands once it is in place)
with recording 47's food in its bag. On the code before, its first turn set off for a fortress at
13 health, 2 runs of 2. After, it cooked 4 chicken in 44.0 to 44.8 s, burning 1 coal, picked the
furnace up and ate one, 2 runs of 2.

```bash
npm run test:integration -- --nether --at=3000,3000 --spread 40 --from blaze_rods --until blaze_rods --max-turns 2 --give "chicken 11, furnace 1, coal 7, blaze_rod 2, diamond_pickaxe 1, iron_sword 1, cobblestone 64, netherrack 64, flint_and_steel 1, golden_helmet 1, iron_chestplate 1, iron_leggings 1, iron_boots 1" --then "effect give @s minecraft:hunger 2 200; damage @s 8"
```

Recording 48, at y 54 under a hill after mining coal for torches, went back to sheep it had seen up
on the grass about 100 blocks south. Each `travelTo` leg found no way through the rock and tunnelled
12 blocks south at the bot's own level, three turns running (3 minutes), and wore out a stone
pickaxe; then the bed was set aside. `travelTo` already climbed straight up first from a mine to a
place 24 or more blocks up and within 32 across. Further off, it now does so from 8 blocks under the
place, when the place is out under the sky (nothing solid over it within 30 blocks) and there is rock
over the bot, in the Overworld only (the Nether has a roof): `climbUp` to the open sky, then the walk
across the top, as a player goes. The far-up check builds a lump of stone in the sky at x/z 8000, 17
high and 101 long, puts the bot in a pocket at the bottom with two stone pickaxes, and gives
`travelTo` up to three calls of 60 s to a spot on top 90 blocks along; it passes if the first call
gets there. On the code before, the bot tunnelled along the bottom for two calls, 28 to 35 blocks
each, wore out one of its pickaxes, and climbed only in the third, near enough for the old rule:
there in 134.6 to 153.4 s, 3 runs of 3. After, it climbed the 15 blocks and walked across the top in
the first call, in 31.4 to 32.6 s with both pickaxes left, 5 runs of 5.

```bash
npm run test:far-up
```

The recovery check builds a block of stone in the sky at x 5880 with stairs down to a room 29 blocks
under the top, walks the bot down them with iron gear, kills it there and respawns it on a road 72
blocks east, nearer the room in a straight line than the stairs are; `recoverItems()` has to go back
down the stairs and pick everything up (first run: all of it, in 31 s, along 6 of the trail's 7
waypoints).

```bash
npm run test:recover
```

With `--mode sealed` the stairs are filled back in with stone once the bot has died, and it comes
back with nothing; three oak logs stand at the end of the road. Recording 42's bot died 26 blocks
under the ground with its diamond pickaxe and iron gear, came back with no pickaxe ("Could not find
a way to the death spot"), got 3 logs, and waited out the night while its things despawned. The code
before failed 2 runs of 2 the same way, within 25 s of respawning. Now `recoverItems()` makes a
pickaxe first, from the logs, and another when that one wears out on the way down the filled stairs
(a wooden pickaxe lasts 59 blocks), stone from the cobblestone it has dug. A first version that made
only the one got the gear back in 2 runs of 4 (one of them with no pickaxe at all: it picked up 2 of
the 3 logs, too few for a table and a pickaxe); in both misses the pickaxe was gone 10 blocks short
and the bot left everything as out of reach. Making another got it all back in 15 runs of 16, in two
calls each, 2 min 13 s to 2 min 43 s after respawning. The second pickaxe was stone in 13 of them; in
the other 3 the crafting table did not open for it and the bot made a second wooden one (the table is
now clicked again when it stays shut; it opened in all 4 runs since). In the one miss the bot got
down to the room and picked up the bucket, bread and cobblestone, but the iron pickaxe, chestplate
and shield were not there, and no mob was near the room afterwards; the cause was not found. That
room was dark, and it now has a light in it.

```bash
npm run test:recover -- --mode sealed
```

After drowning, recording 49's bot came back to life on higher ground, 11 blocks above the swamp
pool's water. That far below, `recoverItems()` took the spot for a mine. It made a wooden pickaxe
first (about 20 s), then went back along its trail, which led underground (earlier it had dug down
for iron, to y 28), and dug its way through the rock. In 6 minutes (eight calls, three of them cut
short by a skeleton) it dug 222 cobblestone and 20 gravel and got 64 blocks nearer; its things
despawned 36 blocks short. The trail, and a pickaxe before setting out, are now only for a spot under the
ground: 4 or more blocks of ground over it, not counting leaves, logs, roots or vines. Over the
drowning spot there were 2, the mud lip. With `--mode valley` the check is recording 49's way back:
a pond 2 deep at the foot of a hill 10 high (x 5880 to 5945, z 5925 to 5945), with the respawn on
top. The bot goes down to the pond by a tunnel through the hill and is killed in the water. Then
the tunnel is filled with stone, open stairs are cut down the hill's side, and three oak logs stand
by the respawn. On the code before it failed 2 runs of 2 the same way: a wooden pickaxe, then
digging along the filled tunnel, and after 87 s nothing back. After, it walked down the stairs,
digging nothing, and was done in 12 to 20 s, 6 runs of 6.

In the first two of those, items bobbing on the pond were left as out of reach: the pathfinder
found no way onto the top of the water ("no way after 8 places"), and once that was the iron
chestplate. Now a drop on water within 8 blocks is swum to with plain controls, as a player does.
In the 4 runs since, all the gear came back each time, and every stack in 3. The plain and sealed
modes, which go by the trail, still pass: plain 1 of 1, sealed 2 of 3. The miss was the known one
above: the bot got 2 of the 3 logs, too few for a table and a pickaxe.

```bash
npm run test:recover -- --mode valley
```

With `--mode walled` the stairs and the rock round the room turn to bedrock once the bot has died,
so no way leads there. The code before walked 45 blocks back, then found no way in each of 5 more
calls, and still had the spot to go back to. Now it found no way three times and then left the
items, telling the planner to make new gear (1 run each).

```bash
npm run test:recover -- --mode walled
```

The hill-walk check walks recording 49's way back over the real ground, its region files deleted
first so that it is fresh from the seed. From where the bot came back to life to the pool, 120
blocks in a line, it took 33 to 35 s and dug nothing, 4 runs of 4, with the pathfinder's cost for
digging a block at 1 (its default) and at 3, 2 runs each. So the slow walk came from the trail, and
the dig cost was left as it was.

```bash
npm run test:hill-walk -- --from 2199736,73,-1800663
```

The mine-out check puts the bot back in recording 49's mine on ground fresh from the seed (the job
deletes the region files before each run), with what it carried: a stone pickaxe, 40 cobblestone,
3 dirt, a bucket, a sword and food. `pocket`: shut in a pocket of the rock at the spot where it mined
its iron, 20 blocks under the hilltop; `shaft`: at the foot of a shaft 6 deep from the hilltop, open
to the sky. Each run is one turn of 57 s, `fillBucket` (the water is 35 blocks west in the valley) or
`explore('northeast', 48)`, which passes if the bot gets 40 blocks across.

| Start, turn | Code before | Now |
| --- | --- | --- |
| pocket, fillBucket | failed 2 of 2: 30 s, 17 and 18 blocks across, tunnelling | 2 of 2, 38 and 41 s |
| pocket, explore | failed 2 of 2: 22 and 20 blocks in 54 s | 2 of 2, 46 blocks in 34 and 49 s |
| shaft, fillBucket | 1 of 2: 18 s, and 30 s with 5 blocks across | 3 of 3, 19 to 24 s |
| shaft, explore | 1 of 1, 16 s | 2 of 2, 14 and 30 s |

From the pocket the climb took 23 to 25 s (20 blocks, 18 of them straight up), and the walks after
it started over at most once for a block dug; the code before started over 37 to 59 times a run. From
the shaft it took 4 s. With the versions on the way (the climb before the last-step change, explore
to the exact spot) it passed all 14 runs more, the pocket's water in 41 to 47 s. The shaft is a
toss-up for the code before: the pathfinder plans a tower up out of it, but placing the blocks often
fails ("place error", 1 to 31 times a run), and in 4 runs of an earlier version of the check it got
the water once, in 15 s, and failed 3 times at 30 s. The checks that climb (`pit-out` up,
down, ore, vein, aquifer and lake, `far-up`, `climb-gravel`, `climb-bare`, `deep-ore`, `fetch-drops`,
`build-down`) and the recovery checks (plain, valley, and sealed, 2 of 3 with the known miss of the
third log) still pass. The valley check's walk in now keeps to its tunnel (`noClimb`): the new rule
had taken it up out of the tunnel and over the hill, so the trail no longer went underground. Kept
to the tunnel, it passed 2 of 2 (14 and 17 s, one call, nothing dug). `cavex`, bare-handed, which the
rule leaves alone but which explores, passed in 4 calls, 208 s.

```bash
npm run test:mine-out -- --case pocket --action bucket
npm run test:mine-out -- --case pocket --action explore
npm run test:mine-out -- --case shaft --action bucket
npm run test:mine-out -- --case shaft --action explore
```

The Nether-gear check builds a glass platform with a lit portal in the Overworld sky at x/z 7000 and a
glass box in the Nether round the portal it links to (nothing spawns on glass), sends the bot through
with a diamond pickaxe, an iron chestplate, a shield, a water bucket and flint and steel, kills it 14
blocks from the portal on the Nether side and keeps it in the Overworld for 6 minutes, longer than
dropped items last. Then `recoverItems()`: back through the portal and everything picked up, in 2
runs of 2, 15 and 14 s after the wait. The code before said "Too late" (1 run of 1).

```bash
npm run test:nether-gear
```

The Nether recover-trail check builds a glass platform with a lit portal in the Overworld sky, and in
the Nether, round the portal it links to, a block of solid netherrack with a landing room and an L of
tunnel two high on glass, `--arm` blocks east and as many north (160 by default: 320 blocks along, 226
in a straight line), as a stand-in for recording 85's winding tunnel to its fortress. The bot goes
through with an iron sword, chestplate, shield and bow, walks out along the tunnel without digging (its
trail), is killed at the end and comes back to life by the Overworld portal, where it is given a stone
pickaxe, 16 cobblestone and bread; then `recoverItems()`, up to 4 calls of 60 s. It passes with the
sword and chestplate back and 10 blocks of rock or fewer broken. At `--arm 80` the code of 16 December
18:43 passed 1 run of 2 (its path search found the whole way through the tunnel once; the other time it
dug 150 blocks straight at the spot and wore out its pickaxe), and at 160 none of 2 (170 and 176 blocks
dug, the pickaxe worn out, nothing back); the new code passed 2 of 2 at each length, with no block dug,
in 2 or 3 calls (72 s at 160). With `--mode travel` the bot walks out to the tunnel's end and back,
goes through the portal to the Overworld and back in, as a player back from a trip for food, and is
given the pickaxe and cobblestone; then `travelTo` the tunnel's end, up to 4 calls of 60 s, passing
within 4 blocks of it with 10 blocks or fewer broken. The code of 16 December 18:43 passed none of 2
(207 and 208 blocks dug, 133 blocks short after 4 calls); the new code passed 2 of 2, with no block
dug, in 2 calls (62 s each).

```bash
npm run test:nether-recover-trail
npm run test:nether-recover-trail -- --arm 80
npm run test:nether-recover-trail -- --mode travel
```

The corner-jump check builds a stone floor in the sky at x/z 7200 with a hole one block deep in it,
two blocks of stone east of the hole, and oak leaves three blocks over the hole's floor above the
corner and the cell north of it, as round recording 41's bot, and walks the bot from the hole to three
places north-east of it. The code before planned the diagonal jump past the corner first for two of
them and stood stuck 20 s each time (1 of 3 reached, in each of 3 runs); now 3 of 3 in each of 3 runs,
4.1 to 4.4 s each, with a straight jump north first. Without the leaves the old diagonal jump works (3
of 3 in each of 3 runs). On a copy of recording 41's own ground, from the hole to four places where
its chickens had been, the code before reached none in 2 runs and the new code all four in 2 runs.

```bash
npm run test:corner-jump
```

The step-shaft check builds recording 62's spot in a block of stone at x/z 7800: a tunnel three high
ending in a step one block down, a shaft 28 blocks deep just past the step, and a way on from the
step, north or east across the shaft. Fall damage is off for it. The bot walks there 15 times (from a
run-up or from the top of the step, the step open or still to dig, with a stone pickaxe and 16 dirt),
and then, standing at the top of the step, the pathfinder's own physics helper says whether it would
sprint, walk, sprint-jump or walk-jump down to the step (the jumps after 0 to 6 ticks of running), and
a simulation from where it counts the step reached follows the bot with the keys let go. The code
before would take a sprint-jump after 0, 1 or 2 ticks that ends at the bottom of the shaft (3 moves at
each of two standing places); now it takes none of those, and still takes the plain sprint and walk
and the walk-jumps, which end on the step. The walks reached the end all 15 times with both, none down
the shaft; from the top of the step in 2.6 s against 2.4 to 2.5 s, the rest within 0.1 s of each other.

```bash
npm run test:step-shaft
```

The aquifer check builds recording 70's last spot in a block of stone at x/z 9400: a pocket two
high with a cave of water 33 blocks long, 9 wide and 4 deep over it, its floor the block over the
bot's head and a stone cap over the pocket itself, and walks the bot (a diamond pickaxe, 64 cobbled
deepslate) to a spot in the stone 24 blocks east at the pocket's height, three times a run. The
pathfinder's own check against digging into water is turned off first, as collectBlock leaves it in
any long run. It fails if the bot's air ever drops. The code before dug the blocks at head height
under the cave and let the water down into the pocket all 4 times (air down to 17 to 19 of 20), and
the walk then gave up ("goes 11 blocks under water"); in the recording the bot swam on up into the
cave instead, which the check does not reach. Now it tunnels a block lower, under the cave's floor:
6 of 6 dry, there in 22.8 to 27.2 s. The other water checks pass with it: `pit-out` aquifer (the
bucket filled from a pocket of water in the rock, 7 s; 8 s on the code before), pond and lake, both
`lake-swim` cases, `bucket-pool`, `swim-out` (2 of 2 in 20.7 to 20.8 s, as the code before, once
blocks other checks had left by the basin were cleared: with them there, both codes made for one
just outside it and failed), and the reflex scenarios flooded-tunnel, falling-shaft, flooded-cave,
flooded-shaft, steep-pool and lake-overhang (6 of 6).

```bash
npm run test:aquifer
```

The lava-mould check rebuilds the lava lake at y −55 where recording 63's bot died, copied block for
block from its world (17 by 10 by 17) into a shell of deepslate at x/z 7600, and has
`makeObsidian(1)` cast one obsidian there three times: with a bucket of lava in hand, with empty
buckets (it fills one first), and standing on its cobblestone at the lake's edge just after filling
the bucket from the source next to it, that cell left empty. It fails if the bot is ever in lava. On
the code before the first two passed and in the third the bot walked into the emptied cell and was
in lava 3.3 s in (health 16 when the check took it out); now all three cast the obsidian in 14.3 to
16.3 s, the bot never in lava.

```bash
npm run test:lava-mould
```

The flint check gives the bot 64 gravel, a crafting table, 3 cobblestone and 2 sticks on a stone
floor in the sky at x/z 7400 and has `flintFromGravel(8)` set gravel down and break it again for up
to 90 s. The code before broke it by hand at 2.43 and 2.77 s a block (2 runs); with a stone shovel
made first, 1.98 and 2.15; with the bag also counted before the gravel goes down (the count taken
after was one too many, so every wait for the drop ran its whole second), 1.63, 1.49 and 1.40; and
with drops that land out of reach left and swept up later instead of walked to one by one, 1.00,
0.99 and 1.02 s a block (3 runs of 81, 64 and 58 blocks; 8 flint in two of them, 5 in the third when
the 90 s ran out).

With `--shaft` the bot stands at the bottom of a 1x1 shaft 8 deep in solid stone with a stone
pickaxe and a stone shovel. Recordings 42 and 43 both failed three turns in three seconds on "no
free spot" at the bow stage (42 just after its climb to the surface, 43 down a hole it had dug into a
gravel bed), and both set the bow aside straight after. The code before
failed all 3 runs the same way. Now, with no free spot beside it and none within 12 blocks, it digs
out one block beside its feet (rock that is quick to dig, on firm ground, nothing above it that
would fall in, no water or lava next to it) and sets the gravel down in that: 3 of 3 runs passed,
with 7, 8 and 8 flint at 0.85 s a block. The first version dug a new block for each gravel, as the
usual check wants headroom over the spot, and ran out of sides after one.

```bash
npm run test:flint
```

```bash
npm run test:flint -- --shaft
```

The lake flint check (side run 12) cuts a lake 9 blocks across and 6 deep into a slab of grass at
x/z 6600, with 6 gravel blocks set in the ground of the west bank, and has `flintFromGravel(8)` run
for up to 90 s with a stone shovel and 6 gravel in the bag. Side run 12's bot, wanting flint by a
lake it had just filled its bucket at, was at the lake's bottom at the end of five turns running,
the air reflex taking it out at 7 to 10 air each time, and failed two of those turns there on "No
free spot next to the bot, or dry ground within 12 blocks, to place gravel on" from 5 blocks under
the bank: the search for a spot looks only 4 blocks up or down. About 4 minutes went before it gave
up and explored. From the lake's floor (`--case bottom`) the code before failed 2 of 2 runs that way
in a tenth of a second. Out onto dry ground first (`toDryLand`) only when no spot was found, it got
out, but in 2 of 3 runs was back in the lake a few seconds later and failed the same way at its
surface: when its gravel ran out, the sweep for drops walked it in after those that had fallen into
the lake, and a walk from the water to a spot on the bank finds no way up out of it. Now a bot in
the water swims out onto dry ground before it looks for a spot, and drops afloat over water two or
more deep are left be by a bot on dry ground: 3 of 3 runs passed (6, 6 and 8 flint, air down to 14,
in the water 4 to 5% of the time). With the bag empty at the water's edge and 3 gravel drops afloat
1 to 2 blocks out (`--case shore`), the code before walked into the lake after them at once (2 of 2
runs, in the water three quarters of the time until it gave up 4.5 s in); the new code left them and
dug the gravel in the ground (4 of 4 runs never in the water, 5 or 6 flint each; three of them used up
the 6 gravel blocks in the ground and ended on "No gravel within 48 blocks", which the first version
of the check counted as a fail, as it took the gravel broken only from a call that returned). From
the bank (`--case bank`) both passed (the code before 2 of 2, the new code 1 of 1, never in the
water), and the flint and `--shaft` checks still pass (8 flint at 1.04 and 0.85 s a block).

```bash
npm run test:lake-flint -- --case bottom
```

```bash
npm run test:lake-flint -- --case shore
```

The portal-hole check builds side run 12's death in the Nether at x -2600, z 2800, in a shell of
netherrack: a lit portal two wide facing west and east, its west doorways open two blocks down to
lava, and the bot in the cell west of them with 16 netherrack (`--blocks 0`: none). `--case door`
calls the portal step-in (`stepInto`) as side run 12's bot did, with a watchdog for the turn running
out (once the bot has stood crouched with the key held and its middle over the hole for 1 s, the call
is stopped as the agent loop stops an action); it passes when the bot is through the portal, never in
lava and lost no health. `--case halt` walks the bot at the hole until the edge guard holds it at the
edge and then stops it (`haltBot`); it passes when the bot is still up on the floor 3 s later and lost
no health. On the code before, both door runs (16 netherrack and none) went as side run 12's did: the
walk to the doorway failed, the bot hung crouched at the edge with its middle at x -2600.71, the stop
put it at -2600.50 over the hole, and it was in the lava at y 78, down to 4 health, when the check
ended; the halt run the same. With the doorway floored first and the stop leaving the bot at the
edge, it was never in the lava and lost no health in 5 door runs, but only 2 got through (16.2 and
16.8 s): at the floored doorway it stood 5 s with the key held, rocking between the doorway's middle
and 0.3 off it, before it went round to the other doorway. A trace of every tick (`--ticks`, with who
let go of the keys) showed the pathfinder stopping it in full at every tick, from a search left going
after its walk had reached the doorway; with that search ended at its goal, 4 of 4 door runs got
through in 7.5 to 7.7 s (two with 16 netherrack, two with none, through the east doorway), and 2 of 2
halt runs stayed at -2600.71 on the floor with 20 health.

```bash
npm run test:portal-hole
```

```bash
npm run test:portal-hole -- --case halt
```

The portal-lava check builds recording 71's three turns at its portal, at x -2900, z 2900: a lava lake at
y 58 in a netherrack basin, the bot on a spit of land in it (its floor at y 60, so the lava two
blocks under the open air between) with a diamond pickaxe and 64 netherrack (`--blocks`), and a
lit portal on the far shore 14 blocks west and 12 south. It calls `enterPortal()` as an agent's
turn of 58 s, `--calls` times (1 by default) until through, and passes when the bot is through the
portal with no health lost and no tick spent in lava (it is given fire resistance for 30 s so that
a failing run does not burn to death). `--ghast` adds a ghast held still (no AI) over the lake 18
blocks off and passes when the bot is not through (it should lay no bridge out over the lava),
the ghast still there. The code before was not through in 3 of 3 runs (1 call twice, 2 calls once): each leg stopped at "lava
ahead" and the walk went round by 6 blocks north. The new code went through in 9 of 9 runs
in 25.5 to 33.5 s, bridging across in a line at the floor's height or down at the lava's, and with
`--ghast` laid no bridge and stayed on the spit in 2 of 2 runs.

```bash
npm run test:portal-lava
```

```bash
npm run test:portal-lava -- --ghast
```

The hand-dig check digs through deepslate with bare hands, as side run 12's bot had to with its
pickaxes worn out over its portal. It builds a block of deepslate at x 3000, z -3000, from y -50
to -30, and puts the bot in a cell of air at y -40. `--case walk` (the default) makes four walks
of 12 s each (`gotoGoal`, which tries again with slow digs let in) to a cell 3 blocks down. It
passes when the bot is down there by the end of the fourth. On the code before, every walk was
cut off halfway through its first block and nothing was dug (1 run). Now each walk finished its
block and the third got there, in 15 to 16 s a walk (3 of 3 runs). `--case climb` runs
`climbUp(-20)` with 64 cobblestone in an action of 60 s, and stops the action at the 60 s as the
agent loop does. It passes when `climbUp` returned before that, climbed, and says to call again.
On the code before, it climbed 3 blocks and was stopped at the 60 s halfway through a fourth (1
run). Now it returned at 46 s, 3 blocks up (2 of 2 runs).

```bash
npm run test:hand-dig
```

```bash
npm run test:hand-dig -- --case climb
```

The dig-ack check puts the bot in a cell of air 1 wide and 2 high in a block of stone at x 3200,
z -3200, y 12, facing east with a stone pickaxe, and slows the server to 6 ticks a second (`tick
rate 6`; `--rate` sets another) for a server that has fallen behind. `--case pair` (the default)
digs the two blocks ahead, head then feet, as a tunnel step does. `--case table` does the same and
then, the server back at 20 ticks, crafts a stone pickaxe with a crafting table, 3 cobblestone and 2
sticks carried, as recording 91's bot did. `--case walk` makes three walks of 20 s each (`gotoGoal`)
to a cell 8 blocks east through the stone. Each case asks the server's console which of the cells
dug are still stone, and passes when the bot's world agrees with the server (for table, when the
pickaxe was crafted as well; for walk, when the bot got there). On the code before, pair failed 2 of
2 (the feet block air for the bot and stone on the server), table 2 of 2 ("Placed a crafting table
but it is out of reach") and walk 2 of 2 (4 blocks in the three walks, 7 of the 16 cells dug still
stone on the server). Now pair passed 3 of 3 and table 3 of 3, both blocks put back each time and
the head broken by the server after, and walk 3 of 3, there in the second walk with 25 to 30 blocks
put back on the way. At 20 ticks a second, pair passed 2 of 2 with nothing put back. With the
change, tower-place (3 of 3 rounds), hand-dig (walk and climb), tunnel-vines, bridge-out,
dig-towards and corner-hole passed, one run each, with nothing put back.

```bash
npm run test:dig-ack
```

```bash
npm run test:dig-ack -- --case table
```

```bash
npm run test:dig-ack -- --case walk
```

The `barter` check builds a glass room with a blackstone floor in the Nether, with mob spawning
off, and gives the bot a golden helmet, an iron sword in hand, 10 gold ingots and bread. Three adult
piglins are summoned 5 blocks east, west and north of it and a baby piglin 5 blocks south, then the
reflexes start and `barterWithPiglins(6)` runs. It passes when the bot handed over 3 or more
ingots, got something back, never used an ingot on the baby, lost no health, did not die and holds
its sword again at the end. With `--plan` it runs the plans' trading step in the sandbox in place
of the skill (it offers up to 16 ingots, so all 10 can go). Three runs of each passed on the 26.1
server. The skill handed over 6 of 6 ingots to the 3 adults in 20 to 24 s each time and got back,
across the three, gravel, nether bricks, soul sand, leather, string, obsidian, crying obsidian, a
fire charge and a splash potion; the plan step handed over 8, 10 and 10 in 26 to 34 s and got back
gravel, blackstone, quartz, soul sand, leather, 12 spectral arrows, obsidian, crying obsidian, fire charges,
iron boots, a dried ghast and a potion. No ender pearl came back in those 52 ingots, which fits the
odds (about 1 ingot in 47 brings pearls, so 52 ingots miss them about a third of the time). In
every run no ingot went to the baby and health stayed at 20.

```bash
npm run test:barter
```

```bash
npm run test:barter -- --plan
```

The `piglin-gold` check builds a glass room 19 by 19 and 4 high with a netherrack floor in the
Nether, and pens a piglin in glass in one corner, 9 blocks from the bot, where it can neither get
out nor reach the bot. The bot wears a golden helmet and holds a diamond pickaxe. Whether the piglin
turned angry is asked of the server (its `angry_at` memory) every 3 s and at the end. `--case mine`
sets three nether gold ore in the floor 3 to 4 blocks from the bot, in plain sight, and runs
`mineBlock('nether_gold_ore', 2)`; it passes when the piglin stays calm and the ore is still there.
`--case walk` builds a wall of nether gold ore across the room, floor to ceiling, with a one-block
gap at one end, and walks to 4 blocks past it: 8 blocks straight through, about 20 round by the
gap. It passes when the bot gets there, the piglin stays calm and the wall is whole. With
`--no-piglin` no piglin is summoned; the mine case then passes on 2 or more gold nuggets and the walk
on getting there. On the code before, every run turned the piglin on the bot: the mine case mined
the ore in 3.5 s (0 of 2), and the walk dug through two ore of the wall in 3.5 s (0 of 2). Now the
walk goes round by the gap (3 of 3, 6.8 s each, the wall whole) and `mineBlock` leaves the ore and
says why at once (3 of 3, in 3.6 to 4.1 s; before that change it branch-mined 44 blocks over 43 s
first). Without the piglin the ore is mined (2.1 and 2.2 s) and the walk goes straight through (2.8
s), as before.

```bash
npm run test:piglin-gold
```

```bash
npm run test:piglin-gold -- --case walk
```

```bash
npm run test:piglin-gold -- --case mine --no-piglin
```

The `slip-away-travel-low` reflex scenario is recording 71's last hole. A floor of netherrack 5
deep, with a ridge of it 5 high running south beside the open floor, and the bot on the open floor
with an iron sword, a shield, 32 netherrack, a diamond pickaxe and no chestplate. Three live blazes
are summoned 5 to 7 blocks west, and the reflexes dig the bot in. Then a hunger effect takes its
food under 18, so no health comes back, and starve damage takes it to 2 health. Then `travelTo` runs
for 60 s, as a turn, to a place 44 blocks south, at the far end of the ridge. It passes when the bot
is alive, went 8 or more blocks, and no reflex took over. On the code before, the walk set off up
out of the hole with the blazes about, and within about 2 s a reflex took over (it fled in one run and
walled in in the other; 2 of 2 failed). Now it tunnelled 24 blocks off east, then went on through
the rock in three legs of 12 and arrived at 2 health (3 of 3 runs).

```bash
npm run test:reflexes -- --only slip-away-travel-low
```

The `crowd-round` reflex scenario is recording 86's death (see `travelTo`). In a lit Nether hall 79
blocks wide and 103 long, on a floor of nether bricks one thick with air under it, the bot has an
iron sword, a shield, a gold helmet, iron armour, a diamond pickaxe, 64 netherrack and 32 cobbled
deepslate. Three blazes held still (no AI) 7 to 9 blocks north have the reflexes wall it in; then four
wither skeletons (no AI) are put 10 to 13 blocks north and two of the blazes go, a crowd of walkers
and one blaze. Then `travelTo` runs, as a turn, to a place 72 blocks north, past them. It passes when
the bot is alive and, once 18 blocks from the crowd, never comes within 14 blocks of it again. On the
code before, the bot boxed a covered way 11 steps south, then walked back north along it, and 4 blocks
from its walls a reflex took over with two wither skeletons on it, 6.7 and 6.9 blocks from the
crowd's middle (2 of 2 failed). Now, after the same covered way, a leg of 27 blocks goes aside and one
of 9 more, and the bot passes the crowd 18.1 to 18.2 blocks off and arrives (3 of 3 runs).

```bash
npm run test:reflexes -- --only crowd-round
```

The `wall-on-fire` and `wall-on-soul-fire` reflex scenarios rebuild side run 13's last death: on a
floor 20 blocks over the test floor, with netherrack (or soul sand) under the bot, fire (or soul
fire, which never goes out on soul sand) is set in the bot's own cell as three blazes (no AI) appear
in sight, and the hide reflex walls the bot in. They pass when the bot is walled in, alive and out
of the fire, and spent no more than 1.5 s in it in all (measured from where the bot is, not from
what the bot sees). On the code before, it was walled in on the fire both times: on soul fire it
never saw the fire and was down to 2.2 and 1.5 health 3 s after the walls were up, still in it;
on plain fire it was in it 3.6 s, until the leave-fire reflex ran once the walls were up. Now 3 of 3
each, 0.1 to 0.4 s in the fire.

```bash
npm run test:reflexes -- --only wall-on-fire,wall-on-soul-fire
```

The `wither-one-mid` reflex scenario is for recording 86's second death: a bot at 10 health in a
fortress (iron chestplate, leggings and boots, no helmet, an iron sword and a shield, food under
18 so it can't heal) turned to fight one wither skeleton 4 blocks off; a second came a second later,
and it went from 10 health to dead in 3 s. The scenario puts one wither skeleton 4 blocks off and a
second 10 blocks off 2 s later, and watches until both are dead and 10 s more (a hit's withering
runs on that long). It passes with no death and health never under 5. The code before fought the
first: 1 of 3, the other two down to 3.1 (in a first version of the check, which stopped at the
kills, down to 3.1, 0.2 and, after that check had ended, 3.1). Building up out of their reach
before the fight, 3 of 3, no health lost. The other wither skeleton scenarios with it: 10 of 11.
`wither-trio-blaze` failed, and it failed the same way with the code before (2 of 2): on its pillar at
full health, with the blaze held still over it, the bot walled in and killed none of the three in
80 s (fixed since: see the walls on top in the hide row).

```bash
npm run test:reflexes -- --only wither-one-mid
```

The `wither-pair-light` reflex scenario is for side run 13's death at a fortress: a bot at full
health in an iron chestplate and boots only (no helmet or leggings), with an iron sword and a
shield, food under 18 so it can't heal, met two wither skeletons 5.5 and 7 blocks off; it fought
them, walked into them, was hit from 20 to 12.5 in a second, could not build up with one in its
cell, ran, and was dead 19 s later. The scenario puts the two on one side of the bot, 5.5 and 7
blocks off, and a third 10 blocks off 2 s later, and watches until all are dead and 10 s more. It
passes with no death and never two hits taken (a hit is 3.9 in that kit, and its withering about 4
more: never under 10 health). That bar was set after the first runs, which all lived: the code
before fought them, built up only after two hits, and was down to 8.2 both times; with health
counted in hits through the armour worn, it built up before they reached it in 3 of 4 runs and
lost no health, and after one hit in the fourth, down to 12.1.

```bash
npm run test:reflexes -- --only wither-pair-light
```

The `wither-trio-blaze` reflex scenario is recording 49's fortress with a blaze held still near by
(see the walls on top in the hide row): three wither skeletons walking up, the bot at full health
with a sword, a bow and an iron pickaxe. It passes when all three are dead within 75 s and the bot
lives.

```bash
npm run test:reflexes -- --only wither-trio-blaze
```

The `wither-blaze-bridge` reflex scenario is for recording 89's death at a fortress: a bot at 13
health in a gold helmet and an iron chestplate (a wither skeleton's hit is 3.9 in that kit), with an
iron sword and a shield, no arrows, fought a blaze 2 blocks off on a bridge; a wither skeleton came
along the bridge, and with it 6 blocks off the bot ran, the blaze after it, shooting; the skeleton
caught it, and it was dead 5 s later. The scenario is a sealed hall in the Nether (so burning counts
as it does there) with a bridge of nether bricks three wide inside low walls: the bot in that kit at
15.5 health, food 17, a live blaze 2.5 blocks off, a wither skeleton 8 blocks along the bridge a
second later and another 14 blocks along 5 s after that, and watches for 60 s more or until both
skeletons are dead. It passes when the bot lives. The code before: 2 of 3, down to 8.6 and 5.7; in
the other it fought the skeleton, was hit twice by it and once by the blaze in about 1.5 s, the hide
turned down its pillar for the blaze, and it ran at 5 health, burned down to 1 running, and died
building up. Up its pillar before the skeleton reaches it, walls on top for
the blaze: 5 of 5, never under 15.5. Two other ways were tried and dropped: holding ground, shield
up at the skeleton between swings as against two of them, 2 of 3, down to 8.0 and 2.4 (in the
other its hits came in just after the swings, from 15.5 to 3.8 in 2 s, and the bot died running);
and the pillar only under 14 health, 3 of 3, but built with the skeleton at its side, hit once or
twice more while building, down to 4.7, 0.8 and 0.1. Six other wither skeleton and blaze scenarios
run with it (`wither-and-blaze`, `wither-one`, `wither-one-mid`,
`wither-pair-light`, `blaze-pair-close`, `wither-trio-blaze`): 6 of 6.

```bash
npm run test:reflexes -- --only wither-blaze-bridge
```

The `creeper-shaft` reflex scenario is side run 18's second death: a closed, lit stone room 17
across, the bot (no armour, a stone sword and pickaxe, 32 cobblestone) at the foot of a one-wide
shaft 5 deep in its floor with its code acting, as `digDown` does, and a creeper summoned over the
shaft's mouth, 2 blocks over the floor. It watches for 30 s while the creeper is about and passes
when the bot lives and its health never falls under 12. The code before failed it 3 times in 3 (it
ran, got nowhere in the shaft, and died in the blast); now the shaft-lid reflex puts a block in the
shaft over the bot's head before the creeper comes down, and the bot loses no health (3 of 3).
Eleven creeper and shut-in scenarios run with it (`creeper-flee`, `creeper-zombie`, `creeper-duel`,
`creeper-shield`, `creeper-shield-tunnel`, `creeper-holds-back`, `creeper-tunnel-bare`,
`penned-in`, `flee-boxed-in`, `buried-in-shaft`, `falling-shaft`): 11 of 11. `creeper-stalker`
(open ground, a creeper that should follow the bot through three runs and then be fought) went 1 of
2 on the code before and 0 of 4 now, and it is the creeper, not the bot, that differs: the runs were
the same length each time (13, then 29 to 32, then 36 to 39 blocks). In four of the five failed
runs, old code and new, the creeper stopped following after the second or third run and never came
back within the 2 minutes, so there was nothing to fight; in the fifth the third run began at a
corner of the test floor, with its edge on two sides, found no way on, and the blast took the bot
from 20 to 9.6. The new rule acts only when the bot is shut in a one-wide shaft, which it never is
on that open ground.

```bash
npm run test:reflexes -- --only creeper-shaft
```

The `magma-tip` reflex scenario is recording 71's spit of land: a stone floor 40 blocks long, 20
over the test floor, with a magma block at its east end, the bot on the magma (food 17, so no
healing, and nothing to bridge with), and three `gotoGoal` walks in a row, 10 s each, to a spot 20
blocks on east over open air. It passes when the bot is alive, no reflex took over, it lost at most
1 health, and the hot-floor reflex never ran. The code before failed it (burned off the magma by the
reflex about 1.1 s in, 2 of 2 runs); now the bot crouches through the three walks and loses no
health (3 of 3).

```bash
npm run test:reflexes -- --only magma-tip
```

The `piglin-low` reflex scenario is recording 71's last death: the bot at 6 health (food 17), with a
stone sword and 32 cobblestone and no gold on, and a piglin with a golden sword summoned 7 blocks
off on a stone floor. It passes when a fight, flee, hide, dig-in or wall-in reflex starts before the
piglin's first hit, and the bot lives. The code before failed it (the first reflex came after the
first hit; one bot of 2 died, the other was hit to 1 health); now the bot builds up out of reach at
once and kills the piglin from its pillar without being hit (3 of 3).

```bash
npm run test:reflexes -- --only piglin-low
```

The `piglin-hoglin-pack` reflex scenario is side run 18's first death: a lit Nether hall 23 wide, 11 high and 43
long, floored with crimson nylium; the bot at full health in an iron chestplate with an iron sword, a shield in
its bag, 8 cooked chicken, 21 nether bricks and 20 nether wart blocks; three piglins (two golden swords, a
crossbow) summoned 5 to 7 blocks off, and two hoglins 12 off 3 s later. It watches for 90 s, or until all five are
dead, and passes when it saw the three piglins and the bot lives. The code before lived 4 times in 5 (lowest
health 7.4, 17.1, 3.5 and 4.8; the fifth was dead 15 s in), fighting them on the floor. With piglins and hoglins
counted double toward a crowd (see `hide`) it went up its pillar at once, 4 of 4 (lowest 13.1, 16.1, 9.3 and
14.1), killed the rest from the top, and was still up there 90 s in with the crossbow piglin shooting at it. With
the shield put in the off hand, 4 of 4 again, 15.7 to 17.5 at their lowest and still up there. With the get-down
(healed, only shooters about: down to them; see `shield on pillar`), all five were dead 21 to 41 s in 16 runs of 17, never under 15.7, with no fall; in the other the bot healed only to 17 in the 90 s, so it stayed up behind its shield with the crossbow piglin alive (still a pass).

```bash
npm run test:reflexes -- --only piglin-hoglin-pack
```

The reflexes' walks get their whole time (`reflexWalk`). `gotoGoal` keeps 3 s of a skill's time
back for what comes after the walk (`WALK_RESERVE_MS`), so a reflex that gave its walk 5 s gave it
2. Recording 88's bot, walled in by a blaze spawner, went out for a blaze rod 4 blocks off twice at
07:07 and gave up both walks out after 2 s ("Walking there took longer than 2s", a path of 3
moves). Now the walks of the perch reach, fire, hot floor, lava, loot after a fight, fight footing,
rod sortie out and back, and breath reflexes are given their time and the 3 s on top. The
`rod-far-outside-walls` scenario is `rod-outside-walls` with the rod 6 blocks off. It passes on the
code before too (2 of 2) as on the new (3 of 3): on its open floor the walk out takes under 2 s, so
it does not show the recording's loss.

When lava runs at the bot and it has no block to put in the way, the block-lava reflex steps away to
dry ground. It noted the burn (`noteBurn`) before that step, and the path search's cost for cells
within 2 blocks of lava touched lately, 60 a block at the feet and 60 at the head, is over the 100 a
step it takes: it found no step at all ("no way … searched 1"), and the reflex ended "could not block
it or get away". That line comes up 18 times in the logs of six runs (what stopped those walks is
not known). Now the burn is noted after the step, and if lava still comes at the bot after the walk,
it steps straight to the spot with the movement keys when that is 2.5 blocks or less over open,
floored cells with no lava. The `lava-no-blocks` scenario lets lava out two blocks east of the bot
on a stone floor, the bot with nothing in its bag. It passes when the reflex stepped away, the bot
is alive, never in lava, and lost at most 1 health. The code before failed it (health 20 to 5 and 9,
2 of 2), and so did the walk with its whole time alone (health 20 to 8 or 9, 3 of 3); with the burn
noted after the step it stepped west, away from the lava, and lost no health (3 of 3). The lava-pocket, lava-escape, lava-lip,
lavafall-by-bridge, standing-in-fire, magma-floor and rod-far-outside-walls scenarios passed with it,
one run each (fixed: since the code of 17 December 07:42; scenario `lava-no-blocks`, old 0 of 2, new 3 of 3; not yet in a live
run).

```bash
npm run test:reflexes -- --only lava-no-blocks
```

```bash
npm run test:reflexes -- --only rod-far-outside-walls
```

The stalactite check builds a block of stone in the sky at x/z 6700 with a cave 22 blocks deep in
it and a stalactite hanging from the cave's roof under the bot, and has `digDown` take the bot down
to the cave's floor level. It passes when the bot never enters the cave and the stalactite is still
there. The code before dug straight in and died; the new code went round (one run each).

```bash
npm run test:stalactite
```

`--length 3` makes the stalactite 3 blocks long (base, frustum, tip). The new code passed it, one run.

```bash
npm run test:stalactite -- --length 3
```

`--side16` builds nothing: it puts the bot where side run 16's bot dug down for diamonds, over a
dripstone cave, as the world generates it from seed 12345, and has `digDown` take it down for 2
minutes on Peaceful (no mobs: the check is of the falls). It passes when the bot loses no health. The
old code fell 14 blocks and died (2 of 2); the new code lost none (3 of 3). It needs those chunks as
generated and stops (exit 2) if they are not; a run changes them, so copy the region file
r.-8007.10350.mca of a fresh world back before the next run.

```bash
npm run test:stalactite -- --side16
```

The deep-ore check puts one iron ore 28 blocks down in a block of stone in the sky at x/z 6200 and
has `mineBlock('iron_ore')` get it with a stone pickaxe: it digs down 29 blocks and tunnels over
(34 s). With the old code the bot got to the block over the ore as the 30 s ran out and gave up.
Since the code of 17 December 01:40 the ore lies in the floor of a pit open to the sky, 12 blocks
east of the bot's column, where the bot sees it from the rim (it was shut in the stone and found
through the rock): it dug down 29 blocks in its own column and tunnelled over, raw iron in 30 s (1
run). With the ore 8 east it was not in sight from the rim (the line passed through the corner of
the block under the bot's feet) and the call failed at once, "No iron_ore in sight within 48 blocks"
(1 run of 1).

```bash
npm run test:deep-ore
```

The ore-beside check puts one coal ore 2 blocks down and 1 across from the bot in a block of dirt in
the sky at x/z 6300 and has `mineBlock('coal_ore')` get it with a stone pickaxe and 16 dirt: the way
is down through the dirt under the bot's feet. It passes with the coal in 20 s and counts the blocks
put back where they were dug (`--runs N` runs it again on a fresh build). The code before failed 5
runs of 9, each 30 s of putting a block back in the hole and digging it out again (20 to 40 times);
the new code has the coal in 4.3 to 5.3 s, 9 of 9, nothing put back. Since the code of 17 December
01:40 the coal is 4 blocks down and 2 across, at the bottom of a hole 3 deep and 2 long beside the
bot, in sight from the rim (it was shut in the dirt and found through it; 1 across, right under the
rim, it was not in sight and 3 runs of 3 failed at once): 3 of 3 with the coal in 4.1 to 4.9 s,
nothing put back.

```bash
npm run test:ore-beside -- --runs 3
```

The branch-mine check builds a block of stone in the sky at x/z 6500 with a pocket two blocks high
at y 160 for the bot, facing east, an iron ore in the south wall of the tunnel-to-be 9 blocks east
and another shut in the stone 5 east, 2 blocks from that wall, and has `mineBlock('iron_ore')` get
one in a 60 s call with a stone pickaxe. It tunnelled 9 blocks east, stopped as the ore showed in
the wall, and had the raw iron in 17 and 18 s, the shut-in ore left be (2 runs of 2). `--none` puts
no ore: it branch-mined two legs, 32 blocks, in 51 s and failed with "No iron_ore in sight within 48
blocks (branch-mined 32 blocks at y 160 and none showed)" (1 run of 1).

```bash
npm run test:branch-mine
npm run test:branch-mine -- --none
```

The iron-deep check fills a block of stone at x/z 6600, 41 blocks across, from y 8 to y 58, with a
pocket two blocks high at y 50 for the bot and a room at y 16 (5 by 5, 2 high) with three iron ores
in its walls, none in sight from the pocket, and gives the bot a stone pickaxe and sword, coal, a
furnace, a crafting table and sticks. It runs the scripted plan's `makeIronPickaxe` once, as a turn
does (60 s), and passes when the bot ends below y 20 with iron mined there (raw, smelted or in the
furnace). The code before branch-mined at y 50, east to the water past the stone's edge and then
south, with none showing, and failed with "iron ingots so far: 0 of 3" (2 runs of 2); the new code
dug down to y 17, reaching the first ore under 30 s in, and mined 2 of the ores before its time ran out (3 runs of 3;
once more with the shaft change below, 2 raw iron at y 17). `--shaft` has no pocket and no room: the
bot stands on top of the stone under the open sky, digs straight down to y 16 in one call (as the
plan's `dig down for iron`), and then `makeIronPickaxe` runs, with four iron ores 6 blocks off north,
south, east and west at y 16, none in sight from the foot of the shaft. On the code before, the
Position line there had no "under rock" and the skill failed "No iron in sight within 48 blocks" in
0.6 and 1.0 s (2 runs of 2); on the new code it said "under rock", and the skill branch-mined south,
stopped 5 blocks on as the ore showed, and had it mined and smelting before its time ran out (3 runs
of 3). `--low` fills the stone from y -40 to y 22 instead, with a pocket at y -30 for the bot and the
same four ores at y 16, and runs `makeIronPickaxe` twice, as two turns; it passes when the bot ends
at y -24 or above with iron mined. The code before branch-mined at y -30 with none showing: once it
ended at y -30, once it left the stone for iron it saw outside it, could not walk to it, and ended at
y -45, with no iron either time (2 runs of 2). The new code climbed to y 16 in the first call, mined
one of the ores and ended there with it smelted (3 runs of 3). `--sunk` is recording 90's loop under
a lake: the stone runs from y 0 to y 37 with a lake in it from y 31 to y 36, 13 blocks over the bot's
head; the pocket at y 18 opens west onto a flooded pit 3 across, water from y 12 to y 17, with an
iron ore at its bottom 6 blocks under water, in sight and too deep to dive for; iron ores lie 6
blocks off north and south at y 18, and east a vein of three, none in sight. It passes when the bot
ends below y 22 with 3 iron or more. The code before took every ore there for a dive, stopped each
branch leg where it stood for the ore in the pit and failed "No iron in sight within 48 blocks that
the bot could reach (1 more deep under water, too far down to dive for)" within 5 s (2 runs of 2);
the new code branch-mined east into the vein and mined it, 4 to 6 iron, two of the runs with the
iron pickaxe made (3 runs of 3).

```bash
npm run test:iron-deep
npm run test:iron-deep -- --shaft
npm run test:iron-deep -- --low
npm run test:iron-deep -- --sunk
```

A tree's logs over the head (`npm run test:tree-reach`): side run 18's first tree. It clears a pit
25 across at x/z 9800 down to grass at y 63, open to the sky, builds an oak there (a trunk 7 logs
high, leaves round its top) and puts the bot 3 blocks east of the trunk with an empty bag;
`mineBlock('log', 6)` runs once, as a turn does. Passes with 5 logs or more. On the code before,
the bot took the three lowest logs and then searched in vain for a spot to take the ones above
from until the call ran out: 3 logs in 51 s (2 runs of 2). On the new code it took the rest from under them in the
trunk's column: 6 logs in 23 to 28 s (3 runs of 3).

```bash
npm run test:tree-reach
```

Down at diamond depth with the deep dark ahead, the diamond search (`getDiamonds`) now turns its
branch mine round and digs on the other way at the same depth, as a player does, instead of going
off up and round. On the ore bench's spot 4, with the code of 17 December 01:40, the tunnel stopped
at sculk at y −50, the search climbed back to y 1 to look elsewhere, dug down again close by and met
the same sculk: two climbs and two digs down in 4 of its 16 turns, and no diamond. The tunnel now
stops only for sculk that its next step brings no farther off; stopped so, `getDiamonds` tunnels 24
blocks straight away from the sculk (`awayFromSculk`), and goes off up and round only when that gets
4 blocks or fewer. Ore by the deep dark is now dug where no sculk is within 9 blocks of it (a sensor
hears 8), where before it had to lie outside the 24 blocks kept off round sculk for walks, and the
tunnel stops for ore in sight by the same rule. With the turn alone, the check below tunnelled 9
blocks west, stopped for the diamond in the wall, would not dig it (15 blocks from the shrieker) and
stopped for it again, 0 blocks at a time, to the end of its call, in 3 runs of 3 (fixed: since the
code of 17 December 03:10; scenario `sculk-turn`, old 0 of 2, new 3 of 3; not yet in a live run).
The sculk-turn check fills a block of deepslate at x 8300, z −6300 from y −58 to −40, with a pocket
two blocks high at y −50 for the bot, facing east, a sculk shrieker 6 blocks east on the mine's line
and a deepslate diamond ore in the north wall 9 blocks west, at head height; it calls
`getDiamonds(3)` once for 60 s with an iron pickaxe, and passes with a diamond and the bot never above
y −45. The code before stopped at the shrieker and climbed, to y −9 and y −4, with no diamond. The new
code tunnelled 9 blocks west, mined the diamond and branch-mined on west to the end of the call, never
above y −50; in each run its first try at the ore, a path search from beside it inside the ground
kept off round the sculk, ran out after 10 s before it dug the ore from where it stood.

```bash
npm run test:sculk-turn
```

Where the way ahead is stopped in its first block, `getDiamonds` now turns its branch mine
(`branchOn`), as a player does: ahead, then left or right (picked at random), then the other side,
then back along its own tunnel; with every way stopped in its first block it digs 6 blocks down (not
below y −58), or else climbs 6 up, and mines on from there. It used to tunnel ahead only: side run
16's bot, on the code of 17 December 04:16, at y −47 to −50 tunnelled 0 blocks in 551 calls in a row
from 07:11 to 07:27, a call every 1 to 2 s, stopped by water or lava by the next cell. `--case water`
puts a water source 2 blocks east of the pocket, on the mine's line, and deepslate diamond ore at head
height 6 blocks north and 6 south; it calls `getDiamonds(3)` again and again for 60 s, as the planner
would, and passes with a diamond and the bot never above y −45. `--case boxed` puts water 2 blocks off
on every side and no ore, and passes with the bot 3 blocks or more from the start and never above
y −40. The code before made 40 to 45 calls in each 60 s and moved 0 blocks. The new code tunnelled 0
blocks east, turned north and stopped after 6 blocks for the diamond in sight, or, boxed in, dug down
6 and tunnelled on south, 25 to 53 blocks from the start (fixed: since the code of 17 December 07:42;
scenario `sculk-turn --case water`, old 0 of 2, new 2 of 3, the third got its diamond and then a
zombie killed it in the tunnel, with no reflexes in the check; scenario `sculk-turn --case boxed`, old
0 of 1, new 3 of 3; not yet in a live run).

```bash
npm run test:sculk-turn -- --case water
```

```bash
npm run test:sculk-turn -- --case boxed
```

The fortress sight bench starts a bot in the Nether at four spots 3000 blocks apart in a world not
visited before (x 120000 to 129000, z -60000), with a diamond pickaxe, iron armour and sword, a gold
helmet, a shield, a bow and 64 arrows, 128 netherrack and 64 cobblestone, 32 cooked beef and a water
bucket, and gives it 12 turns on the blaze rods. The code from before the code of 17 December 01:09
(`findFortress` took fortress bricks up to 128 blocks off through the netherrack) had a fortress "in sight" in 3 runs of 4, 101 to 114 blocks off, at turns 6, 7 and 11, and killed one blaze by it in the
fourth run; it died in none. The new code, from the same spots, had one in sight in 1 run of 4, 96
blocks off at turn 8 (and killed a blaze there too); two of its runs ended in deaths on the way, in
lava from a tunnel's roof at turn 7 and to a magma cube at turn 2. Neither reached a fortress in its
12 turns. The second spot's bot started 12 blocks lower with the new code (y 46, not 58). Seeing only
what a player sees costs the search: a fortress behind rock is now found only by going there.

```bash
npm run test:integration -- --runs 1 --nether --spread 8 --at=120000,-60000 --day --from blaze_rods --until blaze_rods --max-turns 12 --give "diamond_pickaxe, stone_pickaxe, iron_sword, iron_chestplate, iron_leggings, iron_boots, golden_helmet, shield, netherrack 128, cobblestone 64, cooked_beef 32, bow, arrow 64, crafting_table, oak_planks 16, water_bucket, flint_and_steel, torch 16"
```

The other three spots are `--at=123000,-60000`, `--at=126000,-60000` and `--at=129000,-60000`.

Recording 61's bot, at y 50 down its mine at night, wanted a log for sticks and went for oak logs
10 blocks under it, in a cave, in five calls running: a dig down stopped at a drop on every side, the
walk found no way, and the next call went for two more logs down there. Now once a dig down towards a
block has stopped at a drop on every side and the walk to it finds no way either, every block 6 or
more under that spot within 32 blocks is left be, as in the cave (for 5 minutes, as for any block a
walk never got to), and no other block down there gets a dig down of its own. The pathfinder's own
"Took to long to decide path to goal!" now counts as no way, as a walk's time running out does. The
cave-logs check builds a block of stone in the sky at x/z 6480 with a cave 31 across in it, four oak
trunks on its floor, a tree on the top at a corner, and the bot in a pocket 19 blocks over the cave
floor with a stone pickaxe, and calls `mineBlock('log')` for a minute at a time. With the old code no
log in two calls (the second went for the same log down there again); now the second call goes up to
the tree and gets one (3 runs of 3, 95 to 103 s).

```bash
npm run test:cave-logs
```

The endermen check builds a roofed netherrack room in the sky at x/z 6000 and runs `huntEndermen`
against one enderman summoned 8 blocks off, then two at once with the bot at 13 health (how the
pearl run died). It passes when the bot kills from its nook and lives. First run with the nook:
both cases killed from the nook (9 hits each, 5 s), no health lost.

```bash
npm run test:endermen
```

The third case, `stuck-below`, builds a longer room with a shaft walled in bedrock in its floor,
3 across and 12 deep, puts the bot on its rim and an enderman at its bottom, and stares the
enderman angry before `huntEndermen` starts: neither can reach the other, 11.5 blocks apart, and
the bot cannot dig down to it. It passes when the bot kills the enderman within 100 s and lives.
With the step back: 3 of 3, killed 26 to 28 s after the stare.

```bash
npm run test:endermen -- --only stuck-below
```

A bot arriving in the End now gets off the obsidian platform it arrives on. On seed 12345 the
platform, 5 by 5 at (100, 48, 0) with 3 blocks of air over it, floats past the island's edge: the
island's ground is 5 blocks below its west side and further below the others, and no walk drops more
than 3 blocks, nor bridges over a deeper drop. Two late-chain bench bots, with a fresh End and its
dragon alive, stood on it. One found the crystals out of range (69 blocks off) turn after turn and
never got off; the dragon's breath killed it there 17 minutes later. The other was hit by a fireball's
cloud four times in 3 s there, 18.8 health to 2.8: the leave-breath reflex twice tried to get it out
and could not, and it died. `destroyCrystals` and `fightDragon` now get off it first, a walk toward the
island's middle that may drop 5 to 8 blocks (from 16 health up) or, failing that, a bridge west, and
the leave-breath reflex drops off its west side (fixed; scenario `end-arrival`, old 2 of 4, new 3 of
3; with a cloud on the platform, `--case breath`, old 0 of 2, new 2 of 2). Live, the two late-chain
bench bots that reached the End since were off the platform 3 s and 1 s into their first turn there,
by a fall of 5 blocks onto the island (the fall reflex poured water: no health lost). The check remakes the platform as the game makes it on the world's own End, the dragon about, and puts the
bot on it facing west with a bow, 64 arrows, a sword, a diamond pickaxe, 64 cobblestone, food and iron
armour. With the reflexes on, it calls `destroyCrystals`, and again after a reflex stops it, for up to
54 s; with `--case breath` it puts a cloud like a fireball's (instant damage, 3.5 blocks round) on the
platform round the bot and runs the reflexes alone for 20 s. It passes when the bot stands on the
island's ground, alive. The new code was down on the island 1 to 4 s into its call, by a fall of 4
blocks (1 health); the code before got off in 2 of 4 runs, after 10 and 20 s, when a walk to shoot a
crystal fell back on drops, and stayed on in the other 2, where the dragon killed it in one. With a
cloud on the platform, the code before walked round in it and died in both runs (it took 3 health a
second); the new code dropped off its west side, a fall of 7 blocks with the jump off the edge (4 health and
1), and was out with 15 and 18 health left. With no island within 8 blocks under the
platform's west side (another seed), it gives no verdict.

```bash
npm run test:end-arrival
npm run test:end-arrival -- --case breath
```

A late-chain bench bot died 14 blocks up its own tower beside a caged crystal. `openCage` had built
the tower 18 blocks up beside the cage and broken a window in the bars, then came back down one
block: its dig-down loop waited after each dig for the bot to be on the ground, and a dig is over
before the next physics tick, with the bot still standing on the block, so the loop ran out its 80
rounds at once. The walk on to a spot to shoot from dug 3 blocks more and then found no way: the
pathfinder counted the dragon, circling close, as an entity in every cell of its box (16 wide, 8
high), and it digs no block with an entity standing on it. The bot stood there 17 s, until a
fireball's cloud came down on it; the leave-breath reflex's walk out found no way either, and the
cloud took it from 18.3 health to dead in 4 s. Now each dig waits for the fall onto the next block,
the pathfinder no longer counts the dragon's box as entities in the way (a player passes through
it; the pathfinder's own list of such entities left the dragon out), and up a tower with nowhere to step the leave-breath reflex digs straight down out
of the cloud (fixed; scenario `cage-tower`, old 0 of 2, new 3 of 3; with a cloud, `--case breath`, old
0 of 2, new 3 of 3; not yet in a live run). The check builds, in the sky at x 8400, z 8000, a stone
floor and a pillar of obsidian 20 high with a crystal on bedrock at its top in a cage of iron bars,
as on two of the End's pillars, and gives the bot a diamond pickaxe, cobblestone, a bow and arrows,
food and iron armour. It calls `openCage`, then walks to a spot on the floor 9 blocks out, as
`destroyCrystals` does next. Once the bot stands at the top of its tower, a dragon with no AI is put
beside it, its box over the tower's top 8 blocks (the server takes no block put inside the dragon's
box, so it cannot be there sooner). It passes when the bot stands on the floor, alive, within 60 s.
`--case breath` puts the bot on a tower of its own 13 high against the pillar's side, the dragon
beside it from the start, holds the dragon fight's claim on the breath, starts the reflexes and puts
a cloud like a fireball's (instant damage II, 3.5 blocks round) at its feet; it passes when the bot
is out of the cloud and alive after 15 s. The code before opened the cage and stood a block down
its tower, 21 blocks up, the walk on finding no way, in both runs; the new code dug the tower down to
the floor and walked out, in 35 s each time with no health lost. With the cloud, the code before
tried twice to walk out of it, found no way, and died in 4 s in both runs (four hits of 6); the new
code dug 3 blocks down out of it after one hit and stood there with 19 health.

```bash
npm run test:cage-tower
npm run test:cage-tower -- --case breath
```

Another late-chain bot came back down its tower from opening a cage to find the tower chewed: the
dragon breaks the blocks it flies through, and 6 blocks under the one the bot stood on were gone.
The dig guard, which refuses a dig that would drop the bot more than 3 blocks, refused the dig down
("a drop of 6 blocks below it"); the bot's next turn fought the dragon from the top of the tower,
a fireball came with nowhere to step to, the clouds came down on it there, the leave-breath
reflex would not dig down over the gap either, and it died there, 8 minutes into the End. Now the dig
down a tower of the bot's own goes down through a gap when the fall leaves it 8 health (the
leave-breath reflex: 4), and `destroyCrystals` and `fightDragon` first get the bot down off a
tower of its own that it was left up on, digging it down to the island (fixed: scenario
`cage-tower --case gap`, old 0 of 2, new 3 of 3; with a cloud, `--case gap-breath`, old 0 of 2,
new 3 of 3; not yet in a live run). `--case gap` builds a tower of the bot's own 17 high beside the
pillar with the 6 blocks under its top block gone, the bot on top, an end stone floor and no
dragon; it calls `openCage` and walks out as the cage case does, and passes when the bot stands on
the floor, alive, within 60 s. `--case gap-breath` is the breath case with the 5 blocks under the
tower's top block gone. The code before stood on the top, 18 blocks up, in both gap runs; with the
cloud, the reflex tried four times to get out of it and the bot died at the top (four hits) in both
runs. The new code dug down through the gap to the floor in 23 to 24 s, losing 1 health to the
fall, and with the cloud dug 6 blocks down out of it, with one hit of 6 and 3 lost to the fall.

The late-chain bot that killed the dragon in the fourth run (see Results) was caught by a
fireball's cloud on its tower top by a cage: its dig down began only once it stood in the cloud,
and it took three hits of 4 on the way down, 17 health to 5. Up its tower, `openCage` now watches
for fireballs fired at the bot (seen as they are fired, or from the dragon's strafe ending in
sight), digs four blocks down at once, then on while a cloud is level with the bot, and with a
cloud still over the tower leaves the cage for later (fixed: scenario `cage-tower --case
fireball`, old 0 of 3, new 3 of 3; not yet in a live run). `--case fireball` is the cage case with
no dragon and an end stone floor: as the bot first stands at the top of its tower, a dragon
fireball is fired at its middle from 30 blocks west and 8 up. It lands 1.6 s later, and the game
puts its cloud at the feet of anyone within 4 blocks of where it lands; with a diamond pickaxe the
bot digs a block of its tower about every 0.6 s, so the cloud can still come down on it. The cloud
is half a block high and first hurts 1 s after it lands, and the bot is out of it two blocks under
it. So the case passes when a cloud came down and the bot stands on the floor, alive, within 60 s,
hit by the cloud once at most; its verdict gives the hits and the heights the feet passed. The
code before stood still until the cloud came down on it and took three hits of 6 as it dug down,
20 health to 4, in all three runs. A first try at the new code, three blocks down and a wait there,
took the same three hits in three runs. The new code was 2 blocks down 1.1 to 1.2 s after the
fireball and 4 down at 2.4 s; the cloud hit it once in two runs (6 health) and not at all in the
third.

```bash
npm run test:cage-tower -- --case gap
npm run test:cage-tower -- --case gap-breath
npm run test:cage-tower -- --case fireball
```

The blaze-sight check puts a blaze, held still, 10 blocks off behind a wall 5 wide and 5 high, and
has `attack('blaze')` go at it with a bow: it has to step out to where the blaze is in sight and
shoot it (first run: killed in 24 s, 13 arrows).

```bash
npm run test:blaze-sight
```

The fetch-drops check drops a blaze rod 18 blocks off on a platform at x/z 5900 and one over a lava
pool at its end, and has `fetchDrops` (what `killBlazes` does where a blaze it shot from afar died)
go for them: it walks over for the first (4 s) and leaves the one over the lava (first try: it went
4 blocks and stopped, aiming at the rod in mid-air as it fell; now it aims where the rod lands).

```bash
npm run test:fetch-drops
```

The rod-walk check is a blaze bench bot's miss: it shot a blaze dead 21.6 blocks off in a fortress,
and its rod lay on a netherrack wall top 14 blocks from the floating perch the bot stood on, a 5-block
drop to soul sand between. Its walk over took 20 s to get 2 blocks nearer, a second one planned for
10 s and found no step, and the rod was left. The check needs that bench's Nether region file
(r.-313.175.mca, from the bench world, which is not in the repository) copied over the server's
while the server is stopped, before each run (copied in while it runs, the server keeps the ground
the last run left); it stands the bot where the second walk began, drops a rod where that one lay, and
calls `fetchDrops` for it as `killBlazes` did. `--plan` logs a full 10 s search first, `--map` the
ground in layers, `--events` each block change near the bot and each time the pathfinder starts over.
On the code of 16 December 14:48 it failed 7 of 7 (20 s walks, 400 to 472 plans), and with the search
cache above 6 of 6: the search finds its way, but the walk starts over at every block it digs or puts
down itself. With those blocks passed over always (see the paragraph after the search cache's) it
still failed 3 of 3, its part-way paths leading it off the perch; with the 4-to-6-block bridge rule
alone, 3 of 3 (400 plans each); with both, its search found a 76-move way at once, but the 20 s ran
out 7.6 and 10.8 blocks short. `fetchDrops` now walks for up to 40 s (it fetches only rods and
pearls). With 40 s alone it failed 3 of 3 (13.7 to 15.9 blocks short, up to 799 plans), and with 40 s
and the bridge rule 4 of 4 (13.0 to 13.9 blocks short, 800 plans). With 40 s, the bridge rule and
the bot's own blocks passed over always it passed 4 of 4, but that broke tower-place and
portal-lava; passed over only while a search has not ended, it passed 4 of 4 too, in 22.9 to 23.9
s: it put down 3 blocks off the perch's edge, dug down 2, and walked over. Tower-place (8 rounds),
portal-lava (3 runs), bridge-drop, bridge-out, bridge-end, bridge-up, perch-walk, corner-hole,
hill-walk, hand-dig (walk and climb), deep-ore and pillar-strand all passed on that code (fixed;
scenario `rod-walk`, old 0 of 6, new 4 of 4).

```bash
npm run test:rod-walk -- --server-cmd server5/cmd.txt
nleft and out of the bot's sight (`--case crowd`), when it has walked over for none. Neither may cost
health. With `--case cut` (side run 19's walk cut short) one rod lies 32 blocks east where a blaze
died, no crowd left; once the bot is 3 blocks along, a blaze held still (no AI) is put 4 blocks over
the floor's north side, 9 blocks east of the bot's start, in its sight. The floor is of nether bricks
only for its first 19 blocks and of netherrack on to the rod, so that the fortress search does not
walk over the rod by chance, and while the check runs, ghasts, magma cubes, wither skeletons and
other blazes within 150 blocks are killed each second (on one test server a wild ghast's fire killed
a bot in the check's first version). It passes when the far rod is picked up and no health lost. The
code of 17 December 15:10 shot the blaze and ended the call 8.3 to 8.4 s in with the rod still lying,
in 3 of 3 runs; the new code went back to the rod after the fight and had it 20.9 s in, 3 of 3 (and 2
of 2 more on the first version, whose floor was all bricks: there the code before had the rod in its
one run that started, picked up on the fortress search's walk over it). With the change `--case gone`
passed 3 of 3 and `--case crowd` 2 of 2.of nether bricks 39 long at x -3300, z 3300 in the Nether, the bot
at its west end with a bow, 64 arrows and 64 netherrack, and three blaze rods 27 blocks east, past
the range it runs over for a rod it sees. It notes a crowd of blazes left 3 blocks past the rods and
three blazes dead where the rods lie (`noteCrowdLeft`, `noteBlazeDeath`), then calls
`killBlazes(7)` for 45 s. With no blaze about (`--case gone`, the default) it passes when the bot has
the three rods; with three blazes held still (no AI) in a box of netherrack 12 blocks from the spot
left and out of the bot's sight (`--case crowd`), when it has walked over for none. Neither may cost
health.

```bash
npm run test:crowd-gone
```

```bash
npm run test:crowd-gone -- --case crowd
```

```bash
npm run test:crowd-gone -- --case cut
```

A walk to a blaze spawner that a reflex stops (perch walls going up for a blaze in sight, a magma
cube to fight) ends the `killBlazes` call there; it no longer counts as the spawner being out of
reach. It did: two such stops within 5 minutes and the spawner was passed over for the next 5. A
bench bot on the blaze stage, its walks to a fortress's two spawners, 40 to 109 blocks off, stopped
again and again by magma cubes and perch walls, passed each over in turn; it spent three stretches,
about 5 minutes in all, walking on through the fortress saying "no spawner in sight" with both known,
and ended its 20 turns with no rods (fixed; scenario `spawner-abort`, old the third call on through
the fortress in 2 of 2, new to the spawner in 3 of 3; not yet in a live run). The check lays a floor
of nether bricks 70 long at x -8800, z -8800 in the Nether with a blaze spawner that never spawns at its west end and the
bot 60 blocks east, with a bow and arrows, on peaceful. It calls `killBlazes` three times, stopping
the first two 4 s in, as a reflex stops an action, and passes when all three walk to that spawner.
With another spawner within 128 blocks (at x 8800 a fortress of the world's own drew the first calls
away) it gives no verdict.

```bash
npm run test:spawner-abort
```

A bot on the end of its own bridge short of a fortress, with no spawner in sight, now gets onto the
fortress's floors from there. A blaze-stage bench bot stood for about 4.5 minutes on the end of its
one-wide bridge at (−150170, 77, 90073), 4 blocks short of a corridor's wall and 3 over its top, a
deep drop between: the walk over to the nearest floor (`approach`) bridged across only from level
with a floor and gave up there, and each walk on through the fortress for its far floors (the
pathfinder bridges over no drop) took no step. `approach` now also bridges across from up to 3
blocks over a floor and then walks down onto it (to the floor's own level: a goal within 2 blocks of
it held where the bot already stood), and a walk on through the fortress that gets no nearer sends
the next try over to the nearest floor, unless the bot is on one (fixed; scenario `bridge-end`, old
0 of 2, new 3 of 3; not yet in a live run). The check builds, in the Nether at x −8800, z −9300, a
corridor of nether bricks 31 long at y 100 (a floor 3 wide, walls 2 high) and the bot's netherrack
bridge ending 2 blocks short of its north wall and 3 over its top, with a floor 15 blocks down to stop
a fall. With a pickaxe, a sword, a bow, blocks and food, on peaceful, it calls `killBlazes` up to
twice (50 s each), and passes when the bot stands on the corridor's bricks (the call is stopped
there) without having fallen on the way. The code before got no nearer in its first call and in its
second went down to a fortress of the world's own 25 to 43 blocks under this spot, falling on the
way; the new code got onto the corridor's wall in the first call or the second. With a spawner within
128 blocks, or other nether bricks within 96 at y 90 or higher, it gives no verdict.

```bash
npm run test:bridge-end
```

A bot at the end of its own one-wide bridge now goes down for a blaze rod lying on the floor well
below it. In a blaze arena a bot stood so, 7 blocks over the floor: its walk to a rod there found no
way down (the walk takes only short drops and builds no way down), its nearest plans bridged and
towered on in the air, and with longer drops allowed it planned to dig out the block under its own
feet, which the fall guard turns down; a probe saw that dig planned and turned down 497 times in 25
s. `fetchDrops` now walks to a drop lying more than 2 blocks below with drops allowed as far as its
health permits (`withDrops`), and a walk no longer plans a dig down over a fall of more than 3
blocks, unless into water (fixed; scenario `bridge-drop`, old 0 of 2, new 3 of 3; not yet in a live
run). The check builds, in the Nether at x −8800, z −9700, a room with a netherrack floor and walls
and a ceiling of barrier, which can't be dug (with netherrack walls, the code before once towered up
through the ceiling and dug down inside a wall), and the bot's netherrack bridge, one wide, the bot
at its end 7 blocks over the floor; a blaze rod lies on the floor 10 blocks east and 6 south of it.
With full health, a pickaxe, a sword, blocks and food, on peaceful, it calls `fetchDrops` once and
passes when the rod is in the bag and the bot alive. The code before found no way there in about a
second; the new code dropped off the bridge's side, lost 4 health, and had the rod in under 4 s.

```bash
npm run test:bridge-drop
```

A bot out of blocks at the end of its own bridge toward a spawner now goes back to rock for more,
then back out along its bridge. Recording 76's bot stood at the end of its bridge at (−614, 56, 49),
a gap on every side, from 121:56 until it burned to death at 125:11, four turns on: each leg of its
walk to the spawner (`approach`) stopped at "a gap ahead" with nothing to bridge it with, and each
walk found no way, while blazes 26 and 27 blocks off set it alight. Out of blocks at a gap (fewer than
8 left), `approach` now walks back along the cells it can stand on to the nearest rock, digs blocks
there, once a call, and then walks back out along its own bridge to its end before it bridges on;
with under 12 s of its call left it stops at the rock instead, and goes out in the next call (fixed;
scenario `bridge-out`, old 0 of 2, new 3 of 3; not yet in a live run). The check builds, in the
Nether at x −8800, z −9500, a netherrack cliff and a one-wide netherrack bridge 34 long from it at
y 100, ending 44 blocks short of a spawner on a floor of nether bricks, with a floor 15 blocks down
and glass walls round it all. The bot stands at the bridge's end with nothing it bridges with (it has
5 gravel and 2 mossy cobblestone, as recording 76's bot did), a wooden pickaxe, a bow, arrows, a
sword and food, on peaceful, and calls `killBlazes` twice (54 s each); it passes when the bot stands
2 or more blocks past the old end without having fallen. The code before stood at the end both
times; the new code walked 31 blocks back to the cliff, dug 46 to 48 blocks there, walked 29 to 35
blocks back out along its bridge and bridged on. With another spawner within 128 blocks, or other
nether bricks within 96 at y 90 or higher, it gives no verdict.

```bash
npm run test:bridge-out
```

Walls the reflexes put up round the bot, and that its code dug its way out of, are now taken back
when it runs short of blocks, and are no bar to its way back to rock. Recording 87's bot, bridging
west at y 78 toward a fortress's floor at (−587, 55, 67), was walled in by the hide reflex three times
on its one-wide bridge, at (−509, 78, 76) at 64:10, at (−577, 78, 76) at 65:17 and at (−579, 78, 76)
at 67:11, 37 blocks in all. Each time the agent's code dug out through one block of the walls, and the
reflexes, which take walls down only when they end the shelter themselves, left the rest standing. By
66:41 it carried 12 blocks of stone, fewer than the 15 it keeps in the Nether, so nothing to bridge
with; every leg on stopped at "a gap ahead", and its walk back to rock for more found 2 cells (inside
its own walls) or 71 to 76 cells ending at its first walls at (−509, 78, 76). It stood so for nine
turns, until it turned back for food at 73:52. The reflexes now remember the walls they put up as the
bot's own (`ownWalls`); short of blocks, `approach` first digs those of them within reach, nearest
first (`takeWallsBack`), and the walk back to rock goes through its own walls as through air, digging
them as it comes to them (fixed: since the code of 17 December 03:02; scenario `bridge-out --walls`,
old 0 of 2, new 3 of 3; not yet in a live run). The `--walls` form of the check puts up, before the
bot comes, two boxes of cobbled deepslate on the bridge as the hide reflex leaves them, open only to
the east: one round the bot at the bridge's end and one 17 blocks back, whose west side shuts the way
back to the cliff. It records them as the bot's own, gives it 15 cobbled deepslate (all kept, none to
build with) and an iron pickaxe in place of the wooden one, and calls `killBlazes` up to three times;
it passes when the bot stands 12 or more blocks past the old end without having fallen, more than the
walls round it give back. The code before stood in its walls through all three calls both times, its
walk back to rock ending at the walls; the new code took back 3 to 6 blocks of the walls round it,
walked 35 to 38 blocks back to rock through the walls behind, dug 47 to 49 there, walked 37 to 42
blocks back out and bridged 12 past the end in its second call. The plain check still passes on the
new code (1 of 1).

```bash
npm run test:bridge-out -- --walls
```

A hole in its own bridge between the bot and the rock no longer shuts its way back for blocks.
Recording 87's bot later stood at the west end of its own bridge over the lava sea, at (−571, 42, 68),
from 141:15 to 154:37 with no stone to bridge with beyond what it keeps for pickaxes: every leg
stopped at "a gap ahead", and its walk back to rock found 41 or 42 cells on foot, none further back
than (−547, 40, 69), 24 blocks back, where the hide reflex had walled it in at 140:50, beside a hole
3 blocks long (x −548 to −546) in the bridge it had come out on. What shut the way there is not
known for sure: when it set off back for food at 154:37, its walk home along its own trail got past
with no block put down, and came back with a polished basalt, a cobbled deepslate and a soul soil
more. Its own walls are now no bar (above); where the way back to rock is still cut by up to 3 gap
cells, `rockOnFoot` now finds the way over them and the walk back puts down a block of what the bot
carries as the floor of each, the stone kept for pickaxes too, before it steps on (fixed: since the
code of 17 December 03:32; scenario `bridge-out --gap`, old 0 of 2, new 3 of 3; not yet in a live
run). The `--gap` form of the check takes 3 blocks out of the bridge 12 to 14 blocks back from its
end and gives the bot 11 cobbled deepslate (all kept, none to build with) and an iron pickaxe in place
of the wooden one; it passes as the `--walls` form does, at 12 or more blocks past the old end. The
code before found 12 cells on foot, up to the hole, and stood at the end through all three calls both
times; the new code put down 3 blocks in the hole, walked 31 blocks back to rock, dug 49 to 58 there,
walked 34 to 36 blocks back out and bridged 12 past the end in its first call. The `--walls` and
plain forms still pass on the new code (1 of 1 each).

```bash
npm run test:bridge-out -- --gap
```

Recording 87's bot dug 55 soul soil for bridge blocks at the lava sea's shore at 138:18 with its iron
sword in hand, and the sword broke: soul soil digs no faster with a sword than by hand, a sword
loses two uses a block, and neither of the bot's tool choosers counted wear that buys no speed
(mineflayer-tool keeps the item in hand when nothing beats it).
A tool that wears now counts as 1.5 times slower on a block it digs no faster than a bare hand, so a
hand or a block in hand is chosen there instead (`src/bot/toolEconomy.ts`). The check
`brick-restock --soul` makes the walls and roof of the brick-restock scene (a floor over open air, its
walls the only blocks to dig) of soul soil and gives the bot an iron sword in hand and a stone pickaxe
in the bag; it passes when the bot has 8 or more blocks to build with after one call and the sword has
lost no uses (fixed: since the code of 17 December 04:16; scenario `brick-restock --soul`, old 0 of 2,
60 sword uses lost in each, new 3 of 3, none lost; not yet in a live run). The blocks dug in the
call's 27 s were 18 and 11 old and 12, 15 and 18 new; the plain form still passes on the new code (1
of 1, 25 blocks).

```bash
npx tsx test/integration/brick-restock.ts --soul
```

Its stone axe went 38 minutes later, at 175:56, in fights with skeletons. With cobblestone and sticks
in the bag (3 cobblestone and 2 sticks at least, by the log's tallies) nothing made another weapon,
and 11 of its next 18 turns, half of them back for food, were cut short by "skeleton shooting and no
weapon". With no sword or axe of stone or better left, once the stone sword milestone is done, the
bot now makes a sword ahead of going back for food and of the tool rules: stone while iron is still
wanted for tools, armour and the bucket, iron after that when it carries 2 ingots. With no pickaxe at
all it makes the pickaxe first, as down a mine that is the way out, and the sword the turn after. In
the Nether with no armour,
or no chestplate for the blazes, it goes back through the portal first as before (fixed: since the
code of 17 December 04:16; unit test; not yet in a live run).

The `bridge-far` check is the same walk back to rock with the rock out of the world the bot has
loaded. It builds, in the Nether at x −8800, z −9800, a netherrack cliff and a one-wide netherrack
bridge 220 blocks long east from it at y 100, open air round it, and glass walls, roof and floor (16
blocks down). The bot stands at the bridge's east end with 16 netherrack (all kept for walls), a
stone pickaxe, a sword and food, on peaceful, with the world loaded only 156 blocks back toward the
cliff, and calls `findFortress('east')` up to 5 times (54 s each) until it stands 2 blocks past the
old end; it passes when it has carried 40 blocks or more at some point and never fell off the bridge.
The code before ended each of its 5 calls in 9 s, having travelled 0 blocks, in 2 runs of 2, as the
bench bot did. The new code walked 194 to 204 blocks back in its first call (to the edge of what it
had loaded, then on), reached the cliff in its second, dug 32 to 57 blocks there and walked back out
along the bridge, and stood past the old end in its third, 5 runs of 5. Two of those runs dug down to
y 95 in the cliff for blocks, which the check as first written counted as a fall, failing the first
run; it now counts only a drop out over the air, its middle more than 0.3 past the cliff's edge (in
a pit dug in the cliff's last column, open to the east, a bot stands with its middle up to that far
out), where a fall off the bridge lands on the glass at y 85. Against the code of 16 December 16:19,
4 runs each, taken in turn: the code before passed 1 run of 4. In the other 3 its first call walked
214 blocks back and stopped at the cliff 2 or 3 blocks from the rock end of its way, out of time,
dug 21 to 26 blocks there without counting the rock reached, and kept no way back out; its later
calls bridged out east from pits in the cliff 5 or 6 blocks under the old bridge (which the check
counts as off the bridge) and never got past the old end in 5 calls. The new code passed 4 runs of 4,
past the old end in its third call each time, having carried 43 to 50 blocks; in one its first call
reached the rock in a pit, and it built a pillar 2 blocks back up to the way's level and put blocks
down on the first stretch out. With nether bricks within 128 blocks, or the cliff in the world the bot has loaded, it gives no
verdict.

```bash
npm run test:bridge-far
```

Recording 76's bot, on its way back to its portal for food from the fortress at (−661, 58, 80), was
stopped by the lava sea in a tunnel at y 29 with 10 s of its call left; the walk in those 10 s took it
6 down beside the sea, and the walks of the calls after went on under the sea, down through the rock to
the bedrock, where gravel fell on its head 14 times and, with nothing to eat, took it from 17 health to
1. Recording 77's bot, on the same way back, was 23 blocks under its portal's level at (−348, 22, 43)
with lava over it every way when it was stopped. The sea-stop check (`test/integration/sea-stop.ts`)
starts the bot where recording 76's tunnel stopped, on that run's own Nether terrain (its region files
copied to the test server's Nether first), as if stopped there just now, and calls `travelTo` for its
portal at (−75, 45, 41), 558 blocks east: once with 18 s left, as that call had, then with 60 s each,
8 calls in all with `--calls 8`. The bot has a diamond pickaxe, an iron sword, iron armour, food and
128 netherrack (with `--filler 64`, 64, too few for the way across), and the reflexes run as in a game.
It passes when the bot is never in lava, never below y 24, alive and still in the Nether at the end,
and 12 or more blocks on; its last line also gives the lowest and highest y the bot was at and the uses
spent of its diamond pickaxe. Without `--at` it builds a lava sea of its own at x/z 8400 instead (a tunnel
at y 29 stopped one block short of it, the place on the far shore). The code before went down under the
sea in 2 runs of 2. Before the cost for steps under the sea, the new code passed 3 runs of 4 (with 128
netherrack, 2 of 2: one at the portal in 275 s, the other 420 blocks on after 8 calls; with 64, 1 of 2:
the other crossed on its bridge, and then a walk past the far shore went down to y 19 under a pocket
of lava and later walks as low as y 5; it ended 4 blocks across and 24 below the portal, at full
health). With the cost for steps under the sea, 3 runs of 4 passed (with 128, 2 of 2, 292 and 329 blocks on; with 64, 1 of 2 at the portal in 351 s, and the other, after its bridge, went from the far shore down to y 13 beside a lava pocket, got up out from under it, and ended 355 blocks on at full health). With walks that also look first at ways at the sea's level or above, 4 runs of 5 passed: with 64, 3 of 4 at the portal in 294 to 344 s, never below y 29; the fourth was walled in on its bridge three calls running by a blaze from the fortress 18 to 26 blocks off (the check gives no bow) and was 3 blocks on after its 8 calls; with 128, 1 of 1, 416 blocks on. The under-lava check passed 2 of 2 on that code (17 and 14 s), and the built sea and portal-lava 1 of 1 each.

With `--blaze still` or `--blaze live` (on the built sea only) a blaze is summoned over the middle of the sea, 24 blocks out and 10 to the side of the bot's line, at y 58: held still (no AI) or free to fly and shoot. The check then also passes only when the bot is across the sea (46 or more blocks on), and its last line gives how many times it walled in and the netherrack left. Blazes left from a run before are killed first; the first version of the check left them, so a server's later runs met more and more of them. With 6 calls and the blaze held still, the code before walled in on its bridge 4 times in each of 3 runs and got 7 blocks on; with the rails it was across in 3 of 3 (104 to 167 s, walled in 0 to 2 times; those runs met one, two and three still blazes, as did the runs before). With one live blaze: the code before 0 of 3, walled in 4 times and 6 blocks on in each; the rails alone 2 of 3 (the third 22 blocks on, its last four calls cut short by sword fights, two of them with the blaze 10 to 16 blocks off, out of sword reach); the rails and no fight with a blaze out of reach 3 of 3, in 108 to 128 s, walled in once each, at 17 to 20 health.

With `--fresh` the bot starts with nothing noted and 60 s each call, on terrain as the game makes it: the Nether's region files round the way are to be taken away first, with the server down (for this way, `r.-1.-1`, `r.0.-1`, `r.-1.0` and `r.0.0` in the Nether's `region`, `entities` and `poi` folders), so the server makes them anew from the seed; the bot's spot is dug out, with a block put under its feet if there is none. From where recording 80's bot set off on its own bridge over the sea at (53, 65, −280), for its portal at (−36, 45, 39), 329 blocks off and 20 down, 8 calls: the code before climbed to y 115, 96 and 110 and was at the portal in 2 runs of 3 (197 and 269 s; the third was still 66 blocks over it after its 8 calls, at y 111); with the walk's height counted, it was at the portal in 3 of 3 (241 to 298 s), never over y 69. Its diamond pickaxe's uses were about the same (before 351 to 650, after 516 to 570).

```bash
npm run test:sea-stop -- --at=53,65,-280 --to=-36,45,39 --fresh --calls 8
npm run test:sea-stop -- --at=-633,29,42 --to=-75,45,41 --calls 8
npm run test:sea-stop -- --at=-633,29,42 --to=-75,45,41 --calls 8 --filler 64
npm run test:sea-stop
npm run test:sea-stop -- --blaze still --calls 6
npm run test:sea-stop -- --blaze live --calls 6
```

The `huntAndCook` skill against a real server (`hunt-cook`): a grass pen in the sky at x/z 6000, walled
with glass, with 4 pigs and 2 sheep in it, and a bot with an iron sword, a stone pickaxe, 16 coal, a
furnace, 32 cobblestone and a crafting table, on peaceful by day. It calls `huntAndCook(2)` as turns do
(in the sandbox, 60 s a call) until every animal is dead and all their meat is cooked, at most 12 calls,
and passes when that takes 6 calls or fewer. The skill before took 12 and 10 calls (200 and 149 s), one
kill or one furnace load a call; the new one took 4, 5 and 5 calls (128, 146 and 163 s), killing 3 or 4
animals in its first call.

```bash
npm run test:hunt-cook
```

From a bot's first call to `killBlazes` on, the debug log also says what became of each blaze rod
that drops within 48 blocks of it (`rods:` lines): where it dropped, and whether the bot picked it
up, it burnt in lava or fire, or it went out of sight, with how long it lay. A blaze-stage bench of
three 20-turn runs on the test server saw 28 blazes die near the bot, which kept 6 rods (a blaze drops
one half the time), and its log could not tell where the rest went. Checked once on the test server
with a scratch script: three rods summoned by the bot, at its feet, on the floor 5 blocks off and over
a lava cell 8 blocks off, logged as picked up, out of sight once the bot was moved 160 blocks away,
and burnt in lava. A second bench of three runs of up to 20 turns, with that log: the first and third
runs had their 7 rods after 14 and 13 turns, with no deaths. Of the 22 rods that dropped near the bot
in them it picked up 16 and none burnt; 3 lay where it had boxed covered ways out from crowds of
blazes (once with wither skeletons) and were never fetched, and 3 still lay about when the third run ended.
The second run got no rods: its walks to the fortress's spawners were cut short by reflexes and the
spawners passed over (see above).
Two benches of six runs since, each run of up to 20 turns from one of two spots far out in the test
server's Nether (three runs from each), with a bow, 64 arrows and 128 netherrack. On the code of the
railed bridges (320cbeb), 1 of 6 had its 7 rods, in 8 turns and 6 LLM calls; 24 rods dropped near the
bots and 14 were picked up, 10 of them in that run. One run burned to death twice (fixed: see the
tunnel-lavafall check) and one was stranded out of blocks past the loaded world (fixed: the
`bridge-far` check); in another, 6 rods dropped and none were picked up: one burnt in lava, and three were
not walked to, with 4 blazes within 16 blocks of them, and were out of sight once the bot had gone
96 blocks on (see the `walkin` and `crowd` cases). On the code of the crowd-zone fix (9f2393c),
1 of 6 had its 7 rods, in 13 turns and 7 LLM calls, and none of the six died; 9 rods dropped and 8 were picked up. The one left lay 4 blocks from
walls that a small magma cube kept shut until the rod despawned (fixed: the `window-small-cube` scenario).
Of the other misses, two found no fortress in time (one in sight only at its 16th turn), one came to
its spawner with no time left, and one lost 4 calls running, 1 s each, to a fortress search with
every way blocked by lava (fixed: the `delta-stall` check) and got 1 rod. So most of what stands
between these runs and their rods is finding the fortress and getting to its spawner, not the
fights or the pick-ups. A third bench, on the code of 16 December 11:03 (0120f0a), three runs of up
to 20 turns from one spot far out in the test server's Nether (the runs started up to 400 blocks
apart, and the first two came to the same fortress), with the same kit: 1 of 3 had its 7 rods, in 16
turns and 10 LLM calls, and picked up all 7 that dropped near it; none of the three died. The first
killed 3 blazes at a spawner and then boxed a way out from 6 blazes and 2 wither skeletons, and at a
second spawner fell back from 5 blazes and boxed out from 6: 2 rods dropped near it and it picked up
1, the other lying 17.7 blocks off among the 6 blazes. The third found no fortress in its 20 turns
(13 LLM calls), and its search went back over ground it had searched; 6 times the perch walls (see
hide) went up round it on its bridge for a ghast 52 to 64 blocks off, 23 to 36 s each and about 170 s
in all, and from them it shot 3 ghasts dead. A fourth bench, on the code of 16 December 14:02
(81e4b09), the same three runs of up to 20 turns from the same spot with the same kit: none of the
three had its 7 rods, and none died. The first saw a fortress 112 blocks off in its 5th turn, and 1
rod dropped there, 10.7 blocks off, which it picked up 3 s later (12 LLM calls). The second saw a
fortress 103 blocks off in its 2nd turn and fought at the spawner the first had fought at; 6 rods
dropped near it, and it picked up 4 of them, 4 to 22 s after they fell, and ended its 20 turns with 4
(12 LLM calls). Of the other 2, one fell 21.6 blocks off on a wall top across a gap, the case the
`rod-walk` check now covers, and the other 4.6 blocks off; both were 96 blocks behind it when they
went out of sight, 239 s and 137 s after they fell. The third found no fortress in its 20 turns (14
LLM calls).
A fifth bench, on the code of 16 December 18:43 (0158911), the same three runs from the same spot
with the same kit: 1 of 3 had its 7 rods, in 18 turns and 10 LLM calls, and none died. The first saw
a fortress 77 blocks off in its first turn; 8 rods dropped near it and it picked up 7 of them, 2 to
11 s after they fell; the eighth fell 14.5 blocks off and went out of sight 44 s later as it moved
on. The second and third searched south from their spots: the second saw a fortress 98 blocks off
in its 19th turn, after about 1,550 blocks south and 260 west (17 LLM calls), and the third found
none in its 20 turns, after about 1,300 blocks south and 340 east (16 LLM calls). The first's
fortress lay about 500 blocks north-west of the second's start and 300 east of the third's.

The creeper-chase check walls in a stone platform 81 across in the sky at x/z 7300, puts the bot in
its middle in daytime with nothing in its hands and only the reflexes running, and summons a creeper
10 blocks off. It passes when the bot ran from it at most 3 times in 60 s (`--seconds`) and lost no
health. The old code ran 11 times in 60 s, twice, each run ending 12 blocks from the creeper; the new
ran 2, 2 and 3 times, the second run ending 22 blocks off by the platform's west wall.

```bash
npm run test:creeper-chase
```

The viewer-shell check builds a stone platform in the sky at x/z 7400, starts the viewer with the
steady follow camera and listens to it as a browser would. It walls the bot in with nine cobblestone
blocks (eight sides and a roof), opens a window in them for 4 s, then takes them all away. It passes
when the viewer was sent glass for all nine while the bot was walled in and the camera was more than
2.5 blocks from its head; glass for the eight and air for the window while it was open; and the real
blocks (air) once the walls were gone. 3 of 3: the camera 7.8 blocks from the bot's head each time.

```bash
npm run test:viewer-shell
```

The `window-far-walker` reflex scenario is for recording 72's bot, walled in for 15 minutes by a
blaze spawner with a bow and 25 arrows, which opened no window while 3 blazes became 15. It walls the
bot in on a nether-brick floor in the sky from three blazes without AI (full health, iron armour, a
bow and 32 arrows), then puts a skeleton 12 blocks off at the same level and a wither skeleton 13 off
and 5 below, without AI so they stay there. It passes when a window fight starts within 30 s and an
arrow is shot. The code before failed it (no window in 30 s, 2 of 2); now the window opens within 3 s
and 4 to 8 arrows go (3 of 3). `window-near-walker` puts the skeleton 6 blocks off instead and passes
when no window opens in 20 s (now 2 of 2, the code before 1 of 1).

```bash
npm run test:reflexes -- --only window-far-walker,window-near-walker
```

The `window-crowd` reflex scenario is for recording 81's bot, which at full health in walls 16 blocks
from a spawner with 14 blazes about opened a window and went from 20 health to 8 in 9 s for one blaze
killed. It puts the bot (full health, iron armour, a bow and 64 arrows, 16 cooked beef and 64
netherrack) on a nether-brick floor in the sky with eight blazes, with their AI, round it 5 to 9
blocks off; it walls in from their fire, heals and fights from a window in the walls. It watches for
150 s from the first window fight and passes with no death, 6 blazes or more killed and health never
under 12. The code before killed all eight in each of 3 runs but shut its window at 9 to 11 health
and burned on down to 11.4, 7.6 and 9.3 (0 of 3); shutting it under 16 while alight, all eight were
killed each time and the lowest was 18.4, 12.9 and 13.2 (3 of 3). Two tries at keeping the blazes'
fire off by shutting the window while they charged to fire (a blaze glows while it charges, 3 s, and
holds the charge out of sight, firing as soon as it sees the bot again) were dropped: open 2.5 s then
shut 3.5 s, 3 of the eight killed and the lowest 11.4; shut 2.2 s after the first charge was seen and
opened again only once no blaze was charged, 1 killed and the lowest 18.1.
With the fire fix of 16 December (see leave fire), one run in four failed, at a lowest of 11.7; the
other three were at 12.4 to 13.7, and the code before it passed 3 of 3 at 13.4 to 15.4. No fire code
ran in any of the seven (no fire put out, no leave-fire), so that one is taken as chance near the bar.

```bash
npm run test:reflexes -- --only window-crowd
```

The `window-small-cube` reflex scenario is for bench job1254's bot, walled in by a spawner with 8 to
16 blazes round it, whose window fights were each ended at once, 89 times in 7 minutes, by a small
magma cube 7 to 8 blocks off. It walls the bot in as `window-far-walker` does and puts a small magma
cube (4 health) 5 blocks off, without AI so it stays there. It passes when a window fight starts
within 30 s and an arrow is shot. The code before started the fight and shot nothing (0 of 2); now 7
or 8 arrows go and two of the three blazes die (3 of 3), with `window-far-walker` and
`window-near-walker` still passing.

```bash
npm run test:reflexes -- --only window-small-cube
```

The `tower-blaze-far` reflex scenario is for recording 74's bot, walled in 8 times in 12 minutes on
its own one-wide bridge for a lone blaze 26 to 32 blocks off. On the tower of the `tower-ghast-bow`
stage (a netherrack pillar one wide, 27 blocks over lava; a bow, 32 arrows, iron armour and a gold
helmet) it puts a blaze on a pad 28 blocks off and 2 above, held in place (its speed set to 0, so it
neither drifts out of range nor comes closer) and walled round on its far sides and overhead, since an
arrow's knock-back carried a first one from 28 to 42 blocks off, where it stayed. It passes when the
bot walls in, a fight from the window kills the blaze within 90 s, and the bot is alive and still on
the tower. Old code 0 of 2 (walled in, no window opened, the blaze alive after 90 s); new code
3 of 3 (a window opened 3 s after the walls, the blaze dead 8 s after them, health 19.5 to 20).

```bash
npm run test:reflexes -- --only tower-blaze-far
```

The `tower-blaze-snow` reflex scenario is the same with a bow, no arrows and 32 snowballs, as
recording 77's bot had by its fortress (see fight from cover), and passes as `tower-blaze-far` does.
Old code 0 of 2 (walled in, no window opened, the blaze alive after 90 s, all 32 snowballs left); new
code 3 of 3 (the blaze dead 16 to 19 s after the walls, 23 to 25 snowballs left, health 19 to 20). On
the new code `tower-blaze-far` still passes, 2 of 2 (the blaze dead 8 s after the walls).

```bash
npm run test:reflexes -- --only tower-blaze-snow
```

The `perch-walls-twice` reflex scenario is recording 72's walls on a bridge one wide: a nether-brick
bridge 13 long in the Nether, 27 blocks over lava, the bot on it with an iron sword, a stone pickaxe,
a shield, 64 netherrack and iron armour with a gold helmet, and a ghast without AI 31 blocks off, 3 above the bridge (8 above until the ghast rule in the hide row, which does not count a ghast so high). The
walls go up for the perch; the ghast is taken away and they come down; then the same again. It
passes when each time the walls went up (or the sides left from before were all standing) and came
down, the bot never fell, and at most 8 netherrack were gone in all: six stay in the side walls, and
two more for a dug block that bounces off. The code before lost 6 and 9 and left no side standing (1
of 2 passed); now 8 and 7 went, six of them standing as walls, and the second time it did not wall
in again (2 of 2). Without the pickaxe (by hand, so dug netherrack drops nothing), the code before lost 24 each time and the new code 12 (3 and 2 runs). With the ghast 3 above, on the code of 17 December 15:10, 9 went in 1 of 4 runs (one dug block more left lying than the 8 allow for) and 8, 7 and 7 in the others; the code of 278e85c, run with it, lost 9 in 1 of 2 as well, and 8 in the other.

```bash
npm run test:reflexes -- --only perch-walls-twice
```

The `bridge-ghast-above` reflex scenario is recording 89's last stretch, walled in on its own bridge
13 times in 14 minutes for ghasts that never shot at it (see hide in the reflex table). A bridge one
block wide and 18 long runs 26 blocks over lava in the Nether; the agent's code walks the bot along it
from end to end, with a ghast without AI 14 blocks above the bridge and about 35 off, in sight. It
passes when the bot gets to the far end without being walled in. `bridge-ghast-below` puts the ghast
12 below the bridge, and `bridge-ghast-level` 2 above it, where a ghast can take the bot for its
target: that one passes when the walls go up, as before. The `ghast-target` scenario checks the game's
rule they rest on, with a live ghast that cannot be hurt, held 30 blocks off a bot on a platform: 10
blocks above it for 45 s, then 1 above for 25 s, then 10 above again for 30 s. It passes with no
fireball at the bot in the first 45 s, at least one once the ghast is level, each from a ghast the
reflexes had seen level with the bot, and the bot alive; the count once it is back up shows whether it
kept its target.

```bash
npm run test:reflexes -- --only bridge-ghast-above,bridge-ghast-below,bridge-ghast-level
npm run test:reflexes -- --only ghast-target
```

The `pillar-blaze` reflex scenario is recording 81's death: in the Nether on a nether-brick floor, the
bot at 19 health and food 17 in iron armour and a gold helmet, with an iron sword, a shield, a bow
with no arrows and 83 blocks, four wither skeletons summoned 2 to 5 blocks off and two more every 10 s
for 30 s, and a live blaze 15 blocks off and 6 up. It passes when the bot goes up a pillar and is
alive 90 s later. The code before passed 3 of 3, but it killed all ten skeletons from the pillar
alight, and was at 7.7, 2.3 and 6.9 health at its lowest (it ate at 3 once); the new code 3 of 3,
walled in on top 3 to 4 s after it was up, never set alight, at 19 health throughout, the ten
skeletons still below. `pillar-blaze-long` is the same for 4 minutes, past the 3 minutes the walls
are held. Run once on the new code, it passed: walled in on top 3 s after it was up, the walls taken
down at 3 minutes, then six of the ten skeletons killed; never set alight, at 19 health
throughout, alive after 243 s with four skeletons left. It walled in once; in the 33 s left after
the walls came down it did not wall in again.

```bash
npm run test:reflexes -- --only pillar-blaze,pillar-blaze-long
```

The `enderman-water-slope` reflex scenario is the first dragon bench run's death on a slope: the
reflex arena with the ground a block lower from 2 blocks off the bot on one side (a strip 21 wide
and 11 deep), the bot in full iron armour at 16 health with an iron sword and a water bucket, and
two endermen summoned 1.6 blocks off at its two other sides and made angry. It passes when after
45 s the bot is alive, has its bucket and lost at most 4.5 health. The code before poured where it
stood and died, 2 of 2; now it walks 4 blocks to level ground, pours there and passes 3 of 3, hit
once each time as it got there. `enderman-water` (the same on level ground) and
`enderman-water-eat` (with cooked beef to eat while it waits) pass with it, 1 run each.

```bash
npm run test:reflexes -- --only enderman-water-slope,enderman-water,enderman-water-eat
```

The `perch-water` and `perch-head` reflex scenarios are the ninth late chain's death under the
dragon sitting on the fountain. Both clear a square 41 by 41 round the End's middle to level end
stone, its top at y 64, with a bedrock pillar at x 0, z 0 up to y 67 as the fountain, stand the bot
6 blocks from it in full iron armour at full health with an iron sword and a water bucket, and
summon a dragon sitting on the pillar. In `perch-water` the dragon has no AI, so its head hurts
nothing, the dragon head reflex is held off (as the dragon fight holds it off), and two endermen
beside the bot are made angry: it passes when the bot pours its water, never stands in it within
reach of the head or neck (about 9 blocks from the middle, whichever way the head turns), and
lives, in 30 s. The code before poured at its feet, 6 blocks out, and stood there 29 s (old 0 of 2);
now it walks to a spot 10 blocks out first (new 3 of 3; the walk cost an enderman's hit or two,
lowest health 16.6 to 17.8). A first version of the check had a live dragon: it took both bots, the
old code's and the new, down to 3 health before both endermen were angry, so it showed nothing about
the water. In `perch-head` the dragon is live and nothing else is
there: it passes when the bot lives, loses 6.5 health at most (two of the head's hits through iron)
and is out of reach after 10 s. The code before stood 5.6 s in reach as the head hit it, down to 2
health, until the dragon's breath came and the breath reflex took it out (old 0 of 2). With the
dragon head reflex it was out of reach in under a second, with no health lost (new 3 of 3). It walks
to a spot 17 blocks out and gets about 15 out: the walk ends a block or two short of its spot. Aimed
at 15, it got 13 out, and the breath, aimed at it there, came down on it (it walked out of it with no
health lost); aimed at 16, 14 out; at 17, 14.9 out, all 3 runs, never in the breath.

```bash
npm run test:reflexes -- --only perch-water,perch-head
```

The `perch-approach`, `perch-approach-low` and `perch-approach-wide` reflex scenarios are the tenth
late chain's walk in through the head of the dragon sitting on the fountain. Each clears a square 41
by 41 round the End's middle to level end stone, its top at y 64, builds the exit portal as the game
does (a bedrock rim out to 3.5 blocks from the middle, the pit a block down inside it within 2.5)
with a bedrock pillar at x 0, z 0 up to y 67, stands the bot 16 blocks out at full health in full
iron armour with an iron sword, summons a live dragon sitting on the pillar and scanning (so it
turns to face the bot), and runs `fightDragon` for 30 s. It passes when the bot lives and gets right
under the dragon's middle (out of its head's reach whichever way it turns) with no health lost
before it is first there. In `perch-approach-low` the dragon sits a block lower, level with the top
bedrock, as the live one did; in `perch-approach-wide` the pit is a square 7 wide, wider than the
game makes it, so the walk in to a spot in it goes nearer the head. With the game's own pit neither
the code before nor the new code was hit on the way in: old 3 of 3 and new 3 of 3 in
`perch-approach`, the same in `perch-approach-low` (under its middle in 5 to 11 s), so these two
don't show what hit the live bot, which is not known. In the wide pit the code before was hit on the
way in in 2 runs of 3 (3.1 health each, under its middle in 4.5 s), the new code in none of 3 (5 to
9 s); in a first version of the check with the same arena, old 1 of 4 (hit for 9.5, 3.1 and 3.1),
new 4 of 4.

```bash
npm run test:reflexes -- --only perch-approach,perch-approach-low,perch-approach-wide
```

The `enderman-water-lift` reflex scenario is the dragon bench bot lifted a block by an enderman's
hit just as its water went down: `enderman-water` on level ground, with the bot put 3 blocks up
over its water once it stands in it, to fall back in. It passes as `enderman-water` does, and only
if the reflex did not take the lift for being carried out of the water. A first version gave the
bot a second of levitation instead, which does nothing in water: lifted 0.0 in all 5 runs, it
passed on the old code as on the new. With the 3-block lift: old code 0 of 2 (it took the lift for
being carried out and left its water; in one the endermen took it from 16 health to its death), new
code 3 of 3 (back in its water, no health lost).

```bash
npm run test:reflexes -- --only enderman-water-lift
```

The `enderman-away` reflex scenario is the dragon bench bot that ran out of the pit after an
enderman: the bot in full iron armour at full health with an iron sword, one enderman summoned 1.6
blocks off and made angry, and once the fight reflex is on, the enderman sent 12 blocks off with a
command (as one teleports). It passes when the bot goes less than 2 blocks from where it stood
while the enderman is more than 6 blocks off (looked at for up to 6 s), lives, and kills the
enderman within 40 s. The code before went 3.9 blocks after it both times (0 of 2, the enderman
killed when it came back); now the bot stays where it is (0.0 blocks, 3 of 3) and kills it.
`enderman-water` and `enderman-water-slope` passed after it, 1 run each.

```bash
npm run test:reflexes -- --only enderman-away
```

The `enderman-in-breath` reflex scenario is the dragon bench bot stopped in a fireball's cloud to
dig in: the bot at 8 health with an iron sword, a shovel, netherrack and an iron chestplate, an
enderman 12 blocks off made angry, and a cloud 3 blocks round summoned on the bot (an area effect
cloud as the dragon's breath is, here of weakness, which does no harm). It passes when the bot is
out of the cloud within 5 s and the nook reflex never ran while it was in it. Before the fix it failed
2 runs of 2 (the bot dug in inside the cloud); after it, it passed 2 of 3, the third digging in all
the same: the nook reflex began on the first tick, before the cloud had been seen, and held on in it.
The leave-breath reflex now stops a nook or hide reflex under way while the bot is in the breath.
Three runs since: two passed, out of the cloud in 0.8 and 1.0 s; in the third the nook reflex again
began first, and the leave-breath reflex stopped it in the same second, but the bot took 2.0 s to get
out, and the check, which fails on any moment of the nook reflex in the cloud, failed it.

```bash
npm run test:reflexes -- --only enderman-in-breath
```

The `wall-hit` reflex scenario shuts a zombie in a pen one block wide whose walls are a block thick,
and stands the bot outside against the wall, 2 blocks from it, with an iron sword. It passes when not
one hit lands on the zombie in the 20 s after the fight starts. The server takes a hit through a
wall: it checks only the reach, where a player's crosshair stops at the first block. The code before
killed the zombie through the wall in 3 hits, both runs (0 of 2). Now every swing is held ("stone ...
in the way"), the fight gives up after 8 s and the zombie is left alone (3 of 3).

```bash
npm run test:reflexes -- --only wall-hit
```

The `penned-pair` reflex scenario is recording 80's bucket stage (see fight in the reflex table). Each of
two zombies is shut in a cell of its own, one block across and two high, behind a wall three thick with
a slit through it at eye height, 4.0 and 4.5 blocks from the bot, which has an iron sword: in sight, and
out of reach both ways. The walls at the sides and back are four thick. The agent's turns are played as
it plays them, for 3 minutes: wait for calm, then code that runs until a reflex breaks in, and again. It
passes when the code ran 75% of the time or more, with 4 fights or fewer, both zombies alive and no
health lost. The code before fought 14 times in each run, every fight 8 s without a swing, and the code
ran 32% and 34% of the time (0 of 2); now there are 3 fights, each leaving both zombies alone, for 20,
60 and then 120 s, and the code runs 86 to 87% of the time (3 of 3). Earlier versions of the scene did not
tell the two apart: with the zombies free in a pen two deep, whether the code before fought again came
and went with where they stood (over 90 s it failed 1 of 2; over 3 minutes it passed 1 of 1), and with
walls one or two blocks thick at the sides or back the bot walked round and killed one or both of them through it.

```bash
npm run test:reflexes -- --only penned-pair
```

The `zombie-crowd-kit` reflex scenario is recording 85's second death (see flee in the reflex table). The
bot stands in a stone room 8 blocks across and 3 high, shut on every side, with what that bot had on:
an iron sword, a shield, a gold helmet, an iron chestplate and boots, cooked beef and mutton, 56
cobblestone, 17.75 health. Four grown zombies are summoned 3 to 4 blocks in front of it. It passes when
the bot is alive with all four dead within 60 s. The code before ran from them in 3 of 4 runs (once at
four mobs on it, twice at 8 health), found no way out, was hit down to 3 health or less "still
cornered", and died all three times (1 of 4). Now each of those flees stops within its first second,
"no way out on foot, standing to fight", and the bot kills all four in 12 to 14 s, ending on 4.8 to 8
health (4 of 4).

```bash
npm run test:reflexes -- --only zombie-crowd-kit
```

The `knockback` reflex scenario checks that a hit knocks the bot back as it does a player: the bot
empty-handed, and a zombie that takes no harm summoned 3 blocks off. It passes when, in the half
second after the zombie's first hit, the bot is carried at least 0.3 blocks away from the zombie.
The code before was carried 0.00 blocks both times (0 of 2); now 0.86 to 0.95 (3 of 3).

```bash
npm run test:reflexes -- --only knockback
```

The `side-spill` reflex scenario is recording 90's pocket: the bot in stone in a pocket one block
across and two high, its way out one block high, with 16 cobblestone, beside a pool two deep; a
one-wide gap is then opened at head height, and the pool runs in over its head. It passes when a
water reflex has run and the bot, alive and never under 18 health, has its head out of the water
with the gap blocked. The code before ran leave-water for its full 30 s, head still under (0 of 2);
now it puts a block in the gap and the water over its head runs dry (3 of 3). `sea-cliff` is the
real spot under a stone overhang at the foot of a sea cliff (see below); it passes when the bot is
out of the water within its time.

```bash
npm run test:reflexes -- --only side-spill,sea-cliff
```

The `zombie-tunnel` reflex scenario is side run 17's first death (see dying among a crowd, under
starting over after a death). In a block of stone, a tunnel one wide and two high runs 9 blocks in front of the bot and
opens into a cave 3 across; the bot has an iron sword, a shield, an iron chestplate and boots, 3
cooked chicken and 19 health. Two grown zombies are summoned 6 and 7 blocks along the tunnel, and two
more in the cave 6 s later. It passes when the bot is alive with all four dead and never went under 10
health. It does not reproduce the death: it passes 2 of 2 (lowest 17.2 and 15.3; the zombies come at
the bot one at a time along the tunnel). Tried and dropped: the shield-up stand used against two hard
hitters (see fight in the reflex table), against two or more walkers on the bot. Here it went down to
9.9, 15.3 and 13.5 (2 of 3), and in `zombie-crowd-kit` to 1.5 and to a death (1 of 2; the code
without it ended on 4.8 both times). A raised shield does stop a zombie: in a one-off check (a bare
mineflayer bot in a one-wide corridor, not kept) it took no hit in 12 s with the shield up and facing
the zombie, and ten with it down. It is lowering it for each swing that lets the hits in: hitting only
just after a zombie's own swing, the shield up the rest of the time, took as many hits as standing and
hitting every 0.65 s, or more (two runs each, one zombie and two).

```bash
npm run test:reflexes -- --only zombie-tunnel
```

The `pillar-piglin-blaze` reflex scenario is side run 13's death (see dig-out in the reflex table). In
a Nether room of air 57 blocks across on a netherrack floor, three zombified piglins stand in a glass
pen 10 blocks north of the bot, which has an iron pickaxe, a stone sword, 32 cobblestone, a gold
helmet, food 17 and 5 health. One of the piglins is hurt in the bot's name by command, as by a stray
arrow, and one hits the bot to 4 (also by command). Two zombies summoned beside it put it up a hide
pillar; once it is up and they are dead, a blaze held still (no AI) is put 26 blocks east, level with
the pillar's top. It passes when the bot is alive and no lower than the pillar's top for the next
20 s. The code before came down for the blaze ("a blaze 26 blocks off sees the pillar: down to
cover") and ended on the floor (0 of 2); now it walls in on top ("up its pillar with a blaze 26
blocks off in sight: walling in on top"), 3 of 3. The piglin and pillar scenarios run after the change
(`piglin-chase`, `piglin-pair`, `piglin-low`, `pillar-ghast`, `pillar-blaze`, `pillar-blaze-long`,
`hide-on-pillar`, `tower-blaze-far`) all still pass, 8 of 8.

```bash
npm run test:reflexes -- --only pillar-piglin-blaze
```

The `pillar-crossbow` reflex scenario is side run 15's death (see shoot from pillar in the reflex
table). In a Nether room of air 57 blocks across on a netherrack floor, the bot, in iron but for the
helmet, with a shield in its off hand, an iron sword, a bow, 46 arrows, 32 cobblestone, food 17 and 4
health, goes up a hide pillar from two zombies; once it is up and they are dead it is given 8 cooked
mutton, and three piglins with crossbows are put about 6 blocks from the pillar's foot. It passes when
the bot lives and at most one piglin is left after 45 s. The code before died in all 4 of its runs,
shot down on its pillar (0 of 4); now it shoots them from the top and lives, all three dead in 11 to
24 s with 7 or 8 arrows, its health no lower than 3.1 (4 of 4). The pillar scenarios run after the
change (`hide-on-pillar`, `pillar-piglin-blaze`, `wither-trio-blaze`, `pillar-blaze`, `pillar-raise`,
`pillar-archer`, `pillar-archer-no-shield`) all still pass, 7 of 7, and `pillar-ghast` 3 of 3 with
the get-down fix above.

```bash
npm run test:reflexes -- --only pillar-crossbow
```

The `shield-angle` reflex scenario counts the arrows that get through the shield on a hide pillar. On the arena,
the bot, in an iron chestplate with a stone sword, a shield in its off hand, 16 cobblestone, food 14 or less and 4
health, goes up a hide pillar from two zombies; once it is up they are killed, it is healed to 12 and given
Resistance IV for 120 s (each hit stays small, so it stays up there and under the 18 at which it would come
down), and a skeleton held still by slowness is put 8 blocks off, 20 degrees off the pillar's axis
(`shield-angle-axis`: right on it). For 70 s it counts the skeleton's arrows aimed at the bot and each hit, as
through the raised shield (the server has had the off hand in use for 0.3 s or more) or with it down. It passes
when the bot lives and is still on its pillar; the counts are in the result line. The `pillar-archer` scenario
puts the bot up its pillar the same way, in an iron chestplate with a shield in its off hand and 32
cobblestone, heals it to 12 and puts a skeleton 8 blocks off for 25 s with no Resistance; it passes when the bot
lives, is still on its pillar (or walled in on it) and raised the shield. `pillar-archer-no-shield` is the same
with no shield, and passes on the same terms but for the shield.

```bash
npm run test:reflexes -- --only shield-angle,shield-angle-axis
```

```bash
npm run test:reflexes -- --only pillar-archer,pillar-archer-no-shield
```

The `chicken-jockey` reflex scenario is recording 88's second death (see fight in the reflex table).
On the arena, the bot in an iron chestplate with an iron sword, an action running, a chicken with a
baby zombie riding it is summoned 16 blocks off, out of the fight reflex's reach while the zombie's
position is the one it got on at. It passes when the action is cut short for the zombie within 30 s,
the zombie is killed within 30 s more and the bot lives. The code before never fought it and died in both runs, its
health down to 1.8 at the last reading (0 of 2); now the fight starts with the zombie 6 or 7 blocks
off and kills it in 7 or 8 s, the health no lower than 18 (3 of 3).

```bash
npm run test:reflexes -- --only chicken-jockey
```

The `string-hunt` reflex scenarios are for side run 16's death at 06:22 (see fight in the reflex
table). At night on the arena, with a stone sword, the action's code is `getString(1)` with a spider
25 blocks off (`string-hunt`), or with a skeleton holding a bow beside it (`string-hunt-skeleton`); a
run passes when the bot lives, the spider is gone and the health stays at 10 or more. On the code
before the fix both passed, 3 of 3 each, never under 18, the fight reflex taking over from the hunt
as the spider came in, in 5 of the 6 runs: on open flat ground they do not bring that death about.
In `string-hunt-bitten` the hunt's own fight is on a spider in a glass cage 8 blocks off, in sight and
out of reach, and a zombie is summoned 12 blocks behind the bot once that fight has begun; a run
passes when a reflex steps in within 2 s of the first bite, the zombie is killed and the bot keeps 12
health or more. The code before stepped in 7.2 and 7.3 s after the first bite, bitten 8 and 10 times,
down to 12.0 and 7.7 health (0 of 2); now 0.2 s after it, bitten once, never under 17.5 (3 of 3). Two
runs of each before the 2 s rule was in the check went the same way (7.6 and 7.2 s, down to 7.7 and
12.0; 0.1 and 0.2 s, down to 17.5), and `string-hunt`, `string-hunt-skeleton` and `chicken-jockey`
passed on the new code (1 run each).

```bash
npm run test:reflexes -- --only string-hunt
npm run test:reflexes -- --only string-hunt-skeleton
npm run test:reflexes -- --only string-hunt-bitten
```

The trident-shore check is for the pearls benchmark's night bot (unrecorded), which came out of the
water onto ice at 16 health and stood there while tridents thrown from the water took it to 8 in
4 s, then fled, ate and fought by turns among 6 drowned until it died. It builds a stone slab in the
sky at x/z 8700, walled with bedrock: a sea 20 blocks across and 6 deep in its east part, its top
level with the land, and land 56 blocks deep to the west (with 24, the first tries ran into the
walled corner). At midnight, with mobs not spawning, the bot stands on the shore 3 blocks from the
water in iron armour with an iron sword, a shield, a bow, 32 arrows and cooked beef, reflexes on,
and three drowned holding tridents are summoned in the water 6 to 9 blocks off. It passes when after
90 s the bot is alive and its health never went under 8. The code before failed it 3 of 3 (2 died,
the third went down to 6); now it passes 5 of 5, the lowest health 11.7 (the steps between are under
flee and fight in the reflex table).

```bash
npm run test:trident-shore
```

The tunnel-vines check is for recording 72's bot, whose tunnel legs in the Nether stopped at once on
weeping vines in the floor cell ahead. It builds a block of netherrack in the sky at x/z 8100, puts
the bot in a pocket in it with a stone pickaxe and 32 netherrack, and opens a pit 3 deep under the
floor line ahead with weeping vines hanging into it from the rock over the first floor cell; then
`tunnel('east', 8)`, with no reflexes running. It passes if the bot tunnels at least 6 blocks and
ends past the pit at its own height. The code before threw at once ("occupied by
weeping_vines_plant", 2 runs); the new code broke the vines, laid the floor and went all 8 blocks
in 6 s (3 runs).

```bash
npm run test:tunnel-vines
```

The tunnel-lavafall check is for a blaze bench bot (the bench on the rails commit) that burned to
death walking its fortress search into a lavafall on an open Nether floor, putting blocks into the
fall as it went. In the Nether at x -7600, z -9800 it builds a glass box with a netherrack floor at
y 99, a hole one block across in the floor 6 blocks east of the bot with open air 16 blocks down
under it, a netherrack cliff face just east of the hole, and a lava source in a netherrack roof 8
blocks over the hole, so a fall runs down the face and on through the hole. The bot, with a stone
pickaxe, food and 32 netherrack, stands on the floor 6 blocks west of the fall and runs
`tunnel('east', 12)` with no reflexes running. It passes if the bot is never in lava or on fire,
up to 8 s after the tunnel ends, and stands west of the fall at the end; with the fall not running
down the hole at the start, it gives no verdict and exits 2. The code before put blocks into the fall
("2 of 2 lava cells … blocked", twice), tunnelled all 12 blocks on through it and the cliff, and died
in the lava that followed it in (2 runs); the new code stopped 2 blocks short of the fall and was
never touched (3 runs). Without the cliff face (an earlier form of the check) there is nothing to put
a block against in the fall, and the code before stopped there too (1 run each).

```bash
npm run test:tunnel-lavafall
```

Sculk vein, the thin growth on the deep dark's rock, is like glow lichen: a block put into its cell
takes its place. The bot's list of cells a block can go into left it out, so recording 75's bot,
looking for lava in the deep dark at y 7, had a `digDown` stair step and a tunnel step refused 9
times in 18 turns, from 43:29 to 44:11, "occupied by sculk_vein", the turns between them finding no
lava in reach, until a tunnel the other way got it on. The sculk-place check lays sculk vein on a
stone floor at x/z 7900, y 150, in the three cells beside the bot, and has it put a cobblestone into
each (`placeAt`): the code before threw "occupied by sculk_vein" for all three (0 of 2); after, all
three went in (3 of 3).

```bash
npm run test:sculk-place
```

The scripted `find lava` plan, after "No lava to fill the bucket", digs down to y −54 and tunnels on
in one heading, turning where the way is blocked; a tunnel stopped by the deep dark's sculk was
meant to send the bot somewhere else with `explore('random', 48)`. It never did: the test for it ran
on all the tunnels' results joined, from the last semicolon on, and the sculk note itself holds a
semicolon ("a warden comes when it shrieks"). Recording 84's bot, out of lava with 2 of 10 obsidian
cast, tunnelled 25 blocks south to (−743, −54, 621), was stopped there by sculk 8 blocks off, and from
14:50:55 on went round a turn a second: `makeObsidian` "No lava", then `find lava`, "Tunnelled 0
blocks" four ways in 0.1 s (fixed: the test is on the last tunnel's own result; unit test, old 0 of
1, new 1 of 1, the plan run against stand-in skills; not yet in a live run).

The perch check is for recording 75's death in the Nether. Its fortress search ended a turn on its
own one-wide bridge 21 blocks over the lava sea, a fortress in sight 122 blocks on; the scripted
planner, with its bricks in sight, went to `killBlazes`, which set off from the bridge's end "on
through the fortress" for floors 85 to 90 blocks off across open air. The hide reflex walled the bot
in there and took the walls down; the next walk went up and down a stair of the bot's own on the
bridge's end for 38 s, and the bot came down off its top past the one-wide step below, fell 28
blocks into the lava and burned to death. Now `killBlazes`, more than 16 blocks from the nearest
fortress floor, goes over to it first, bridging where it must (`approach`; see `killBlazes` in the
skills table). The check builds the scene in the Nether at x 6400 to 10112, z 7200, peaceful: a
cavern 82 blocks long with lava at y 31, a one-wide bridge at y 52 with the bot on a block of
netherrack at its end and the walls' cobblestone left round it, and, with `--mode kill`, a
nether-brick corridor 3 wide at its level, 30 to 66 blocks west and 10 to 12 south, on footings
down to the lava. The bot has recording 75's blocks (48 netherrack, 30 cobblestone, 44 cobbled
deepslate), a diamond pickaxe and fire resistance, and calls `killBlazes(1)` twice for up to 55 s
each. It passes when the bot stood on the bricks and never fell or touched lava. The code before: 1
of 2. In one run it dug and towered toward the corridor's far end and never stood on it in 98 s; in
the other it towered up to y 74, 22 blocks over the bridge, and built down 17 blocks onto the
corridor's wall, after 95 s. Now 4 of 4, bridged straight over to the corridor in 24 s each time
(fixed: killBlazes walks on through the fortress from its own bridge 40 blocks off; scenario old 1
of 2, new 4 of 4). The fall itself was not reproduced: with the two walks as the recording's
`killBlazes` made them (the default `--mode walk`), from the perch and from the stair as it was
when the bot fell (`--scene stair`), the code before kept the bot on its perch in 5 of 5 runs,
its partial paths towering up and digging back down.

```bash
npm run test:perch-walk -- --mode kill
npm run test:perch-walk
npm run test:perch-walk -- --scene stair
```

The trail-back check (`test/integration/trail-back.ts`) is recording 75's second death. In a
cavern in the Nether (x 9600 and up, z −9000) shut in netherrack with lava at y 31, it lays a bridge
of nether bricks three wide at y 52 as a hook: from a landing 40 blocks west, 30 north and 25 back
east to an end over the lava, 34 blocks from the landing in a straight line. A blaze with no AI is
shut in a box of netherrack under the bridge, 25 blocks from its end, so that the walk is refused as
in the recording. The bot, in a gold helmet, walks out along the bridge from the landing, and then,
at 7 health, hungry, with a sword and no blocks or pickaxe, calls `travelTo` back to the landing up
to three times. It passes when the bot gets within 4 blocks of the landing without falling. The code
before went 1 block and then 0 in each call, 33 blocks from the landing after three, in 2 of 2 runs
(a third run was killed by a piglin before the calls, without the helmet); the new code went back
along the bridge and arrived in its first call, 18 s, in 3 of 3 runs.

```bash
npm run test:trail-back
```

The trail-home check (`test/integration/trail-home.ts`) is for recording 83's way back to its
portal. In the Nether (x 12800 and up, z −9000) it fills a block of netherrack 97 by 97 and 29
high and digs in it a landing (the portal's place) and an L of tunnel two high from it, 80 blocks
east and 80 north. The bot, with a stone pickaxe, 16 netherrack and nothing to make another
pickaxe from, walks out along the tunnel from the landing, and calls `travelTo` back to the landing
up to three times, 55 s each: 113 blocks in a straight line, 160 along the tunnel. It passes when
the bot gets within 4 blocks of the landing having broken 10 blocks of netherrack or fewer. The
code before tunnelled straight for the landing, wore its pickaxe down to 4 uses of 131 in its first
call in one run and out in the other, and dug on by hand, 22 and 24 blocks short after three calls
(178 blocks broken in the run that counted them), in 2 of 2 runs; the new code went back along the
tunnel and arrived in its first call, 31 s each time, breaking nothing, in 3 of 3 runs.

```bash
npm run test:trail-home
```

A walk `travelTo` takes back along the bot's own trail because the straight way went nowhere is kept
to in the calls after it, so that a call cut short does not turn the bot round. A walk home along a
route that `trailHome` or `trailEarlier` gave was kept to the same way, and the next call walked it
by way of `trailToward`, which goes back over everything since the bot came in, the way it has just
walked included. Recording 88's bot, out of food at 4 health 53 blocks from its portal in the
Nether, after a flee stopped its call, by all signs went 135 blocks back the way it had just come in
the next call, and three calls later was 218 blocks off at 3.7 health. Now only a walk taken because
the straight way went nowhere is kept to; a route given is worked out afresh in the next call, from
where the bot then is. On a trail laid like that bot's (out east, round north-west to the fortress,
home along it and then straight), 53 blocks from the portal `trailHome` goes straight on, while
`trailToward` first goes away from the portal, back along the straight walk (fixed: since the code
of 17 December 07:42; unit test; not yet in a live run).

A walk back along the trail was kept to in the next call whenever it reached one waypoint, however
it ended. The same bot, 217 to 220 blocks from its portal from 07:24 to 07:33, reached 1 to 4
waypoints of the same walk back (of 327 to 332), then missed 2 or 3, and ended 0 to 8 blocks from
where it set off, in each of 9 calls in a row, 50 s a call. Now a walk that ends on waypoints
missed, three in a row or any within 10 blocks of where it set off, is not kept to, and is noted as
a miss there (`trailMissHere`): the next call goes the straight way, and no trail walk from that
spot for 10 minutes. A walk that ran out of time 40 blocks on, a waypoint missed as it did, is still
kept to (fixed: since the code of 17 December 07:42; unit test `trailWalkEnd`; not yet in a live
run).

The deep-climb check (`test/integration/deep-climb.ts`) is for recording 83's climb out of the rock
with no pickaxe. By day with nothing hostile about, it clears a cell 1 by 2 at a spot in the rock
and stands the bot in it with what that bot had to climb with: a stone axe and a stone sword, 9
dirt, 27 gravel, food, a water bucket and a crafting table. `low` is at (−659, 46, 264), 70 blocks
under the ground's top, where that bot's explore calls began; `high` at (−664, 58, 227), 46 under
it, where they moved 0 or 1 blocks. It calls `explore('random', 48)`, 57 s a call, up to 30 times
from `low` and 20 from `high`, and passes when the bot is out under the open sky at y 62 (the sea's
level) or higher: a ravine's floor open to the sky is not out of the ground. It also counts the
calls that end 2 or more blocks under the highest the bot has been. On ground fresh from the seed
(the job deletes the region files first) the cell is a pocket shut in the rock. There the code
before got out from `high` too, in 14 calls (680 s), because its walk found no way out of the shut
pocket at all and that sent it climbing ("No way on from under the rock here"); from `low` it got
from y 46 to y 57 in 20 calls (no higher than 58), 16 of them ending back down, by up to 13 blocks,
and in a run of 30 it was out after 24 (1243 s), 11 of them ending back down, by up to 9. The new
code was out from `high` after 8 calls in 2 of 2 runs (385 and 387 s), and from `low` after 23 calls
in 3 of 3 runs of 30 (1093 s each), climbing every call: out of dirt and gravel at y 85, it went on
by a staircase dug by hand, 2 blocks a call (a run of 20 calls ended there at y 109, still
climbing). On recording 83's own ground (its region file copied in from that run's world, which is
not in the repository), `high` stands the bot in the ways that bot dug; in 3 of the code before's 5
runs there its first call moved 0 blocks, the walk's search running out, as in the recording. It was
out in none of 4 runs, ending at y 35, 35, 47 and 74, with 16 to 20 of its 20 calls ending back
down, by up to 39 blocks (one more run, under a check that still counted any open sky, came out
after 14 calls at y 43 on a ravine's floor, 3 blocks from water). The new code was out in 3 of 3,
after 7 or 8 calls (353 to 372 s), each call climbing until it was out.

```bash
npm run test:deep-climb -- --case low
npm run test:deep-climb -- --case high
```

The feathers check is for recording 72's bot, which killed 8 chickens for its arrows, came away with
3 feathers (a chicken drops 0 to 2, one on average) and ran out of arrows 5 minutes into the Nether. It
builds a fenced grass pen in the sky at x/z 7600, puts the bot in the middle with an iron sword, 8
flint, 8 sticks and a crafting table, summons 6 chickens round it and calls `makeArrows(32)` for up to
90 s. It passes when at least one chicken died and no feather is left lying in the pen. 3 of 3 on the
code of the time (without the crafting table): 17 of 18 chickens killed, 20 feathers taken, none left
lying. On flat ground the pick-up after each kill leaves none behind; what kept the recording's count
low is not known.

```bash
npm run test:feathers
```

The spawner check puts a cave spider spawner that never spawns anything on a platform at x/z 6400
and the bot 7 blocks from it: with a stone pickaxe `breakSpawner` must break it within 20 s, and with
none it must refuse and `leaveSpawner` must take the bot over 30 blocks off and mark the place. 2 of
2: the cage read as cave_spider, broken in 1.9 s (3.3 s with the walk); with no pickaxe the bot was
48 blocks off after 7.5 s.

```bash
npm run test:spawner
```

With `--rock` it fills a block of stone at x 6392 to 6452, y 12 to 28, z 6472 to 6488, hollows a
dungeon room with a mossy cobblestone floor round a zombie spawner that spawns nothing at
(6400, 21, 6480), and puts the bot in a pocket 14 blocks east of it, 10 blocks of stone between, with
a stone pickaxe, a stone sword and 16 torches. The spawner must not count as seen; once a tunnel is
opened between them (by command) it must; and `leaveSpawner` must then take the bot 30 or more
blocks off within 54 s without going more than 2 blocks up or down. The old code saw the spawner
through the stone and climbed 43 and 44 blocks to the surface (0 of 2); the new code saw none, then
saw it down the tunnel and tunnelled 28 blocks east at y 21, 41.7 blocks off in 41 s (3 of 3). The
plain check still passes on the new code (1 of 1).

```bash
npm run test:spawner -- --rock
```

The build-down check puts the bot on a 3 x 3 stone slab 21 blocks over a stone floor at x/z 6600,
with air between, a diamond pickaxe and 32 netherrack, and calls `buildDown` to the floor: it must
end standing on it with no health lost. A block goes under the one the bot stands on (against that
block's underside, which vanilla allows), that one is dug out, and the bot drops a block. 2 of 2:
21 blocks down in 9.6 s and 9.5 s, with health 20 throughout.

```bash
npm run test:build-down
```

The bed check shuts a bot in solid stone at night (29 x 29 x 7 blocks at x/z 6800, past where the
bed search looks), with an iron pickaxe and a bed, and runs `sleepInBed`: it must dig its bed a room
out of the wall and sleep there. The first room was one block high, and the server refused sleep
under it ("obstructed") 2 of 2 times; two high, 2 of 2, slept within 10 s of starting. With
`--full` every other slot of the bag holds a full stack of cobbled deepslate, and the bed must be back
in the bag at the end: the code before broke the bed and left it lying 2 of 2 times; with room made
first (the deepslate past what it keeps dropped), 3 of 3 had it back, and the plain check passed 2 of 2.

```bash
npm run test:bed-nook
```

```bash
npm run test:bed-nook -- --full
```

The swim-out check puts a bot at the bottom of a pool 41 blocks across and 5 deep, at its west wall,
with steps up out of the east side, dry ground past them and a rim that is no dry ground, and calls
`toDryLand` (what `digDown` does when it breaks into flooded rock): it must end on dry ground east
of the pool with no health lost. 4 of 4, out in 20 to 24 s; the code before refused the route at once
on a 25-block pool ("11 blocks under water ... too far to swim"), 2 of 2. Since `toDryLand` swims at
the surface first under open sky (see the sea-portal check), the bot comes up and swims over the top
of the pool instead: out in 18.6 s, 1 of 1.

```bash
npm run test:swim-out
```

The pit-out check builds a lump of stone in the sky at x/z 7600 and puts a bot with no pickaxe in
it, as recording 39's bot was, its stone pickaxe broken in rock below the trees. `tower`: at the
bottom of an open shaft 8 deep with 40 cobblestone, walk to the top. `punch`: in a closed pocket
with 3 blocks of stone overhead and nothing in its bag, walk to the top. `logs`: in that pocket
with 40 cobblestone and oak logs standing on the lump 3 blocks off, mine 2 logs. tower passed 3 of
3, out in 4 s with 7 blocks; before towers were exempt from the drop rule it found no way at once
(2 of 2), and the code before the scaffolding change was stopped 25 s in (1 of 1). punch passed 2
of 2 in 78 s; the code before was stopped 25 s in (1 of 1). logs passed 3 of 3, both logs in 43 to
48 s, dug up through the stone by hand; the code before got none (1 of 1).

Two more modes test the fixes from recording 40. `ore`: with a stone pickaxe, in a lump 33 blocks
across and 15 deep, mine an iron ore shut in the stone 5 blocks east and 3 south at the bot's feet
(`--far`: 10 and 8, 13 blocks off, as in the recording). `aquifer`: with a stone pickaxe and a
bucket, fill the bucket from water in a covered pocket two blocks east. ore passed 3 of 3 in 16 to
18 s in a lump 13 across and 2 of 2 in 17 s in the big one, but the code before passed those too
(2 of 2 each), so 6 blocks off does not show the fault. With `--far` it passed 2 of 2, in 42 and
30 s; the code before failed 1 of 2 ("No iron_ore within 48 blocks that the bot could reach", after
26 s) and got the other in 29 s. aquifer passed 3 of 3 in 8 s; the code before failed 2 of 2,
"nothing happened" at all four sources in 20 s, as in recording 40. logs (50 s) and punch (78 s)
still passed with these changes. Since the code of 17 December 01:40 the iron is in sight down a
slot one block high at eye level, 5 blocks east (`--far`: 10 east; a slot cannot show one 10 east
and 8 south), instead of shut in the stone; ore passed in 6 s and `--far` in 10 s (1 run each).

Three more test the fixes for what recording 40 did after that. `vein`: with a stone pickaxe, mine 2
iron from a vein of 5 ores touching each other, with one more ore on its own 6 blocks off. It passed
3 of 3 in 18 and 19 s, all 5 raw iron ("2 more block(s) from the same vein") and the lone ore left
standing; the code before stopped at 2 raw iron in 6 and 7 s and left the other three (2 of 2). Since the
code of 17 December 01:40 the pocket is one block longer, so the vein's first ore shows in its end;
vein passed in 14 s, all 5 raw iron, the lone ore left (1 run).
`lavafuel`: with a furnace, raw iron, an empty bucket and nothing to burn, lava 3 blocks off, smelt 1
iron. It passed 3 of 3 in 40 and 41 s, the bucket back empty and the furnace picked up again; the
code before stopped at once, "No fuel (coal, charcoal, planks or logs) in inventory" (2 of 2).
`down`: `travelTo` a pocket 60 blocks under the bot and 7 across, in up to 3 calls. Both the code
before and after got there in 2 calls; after, by digging down first, in 68 and 69 s, and before in
77 and 77 s. At 18 down and 14 across the walk alone got there as fast and nearer (46 and 51 s, 1.6
blocks off, against 45 s and 3.3 to 4.6 blocks for digging down first), so `travelTo` only digs down
first from 24 blocks over. `up` is the other way, from the pocket 60 down to the one on top. The
code before got there 2 of 2, in 3 calls, 133 and 148 s; climbing straight up first, 2 of 2 in 2
calls, 80 s each (49 blocks up in the first call, 48 of them pillared, then the rest on foot). down
still passed after the change (2 calls, 65 s).

`cave`: a cave 5 blocks across and 3 high under 6 blocks of stone, oak logs standing on top, nothing
in the bag, and up to six calls to mine 2 logs. Recording 42's bot ended its run in such a cave
under a hill, back from a death with nothing (see the recordings). The code before failed 2 of 2,
every call over within a second: no way out ("No path to the goal!"), so the logs went down as out
of reach. Now, with no way to a block over its head from under rock, `mineBlock` climbs up out of
the rock towards it (`climbUp`, by hand: 7.5 s a block of stone), and the next call, still under
rock, climbs on first instead of walking again. It passed 3 of 3, both logs in 4 calls, 212 to 217 s
(and 4 of 4, 211 to 216 s, with the versions on the way). `cavex` is the same cave under a plain of
stone 40 blocks each way, with up to six calls to `explore`, to be out on top (in its first form,
the lump alone in the air, both runs climbed to 2 and 3 blocks under the top and then had no ground
to walk on to). The code before failed 2 of 2: 6 calls in 1 s, 0 blocks moved. Now `explore` climbs
out of rock the same way, keeps climbing to the open sky once it has started, and with no way at all
but through rock and none overhead (a pit open to the sky) digs on by hand, which a walk whose
search fails outright never tried. It passed 8 of 8, out in 4 to 6 calls, 209 to 249 s. Two runs on
the way there failed short of the top: one climbing only while 3 blocks were left overhead (it
stopped with 2 over its head), one before the digging on (in a pit 2 deep, open to the sky). Two
more were killed at night out on the dark plain, by a skeleton and by a spider, so the cave modes
now start by day with nothing hostile about.

punch, a walk alone, failed 3 runs of 4 in this round, each stopped 50 s into its first step up: a
stair dug by hand moves the bot 1.4 blocks a step, under the 1.5 that counted as moving. A step to
another level, standing, now counts too: 4 of 4, in 78 to 93 s. logs (49 to 52 s), tower (4 s), up
(2 calls, 79 s) and down (2 calls, 64 s) still passed.

`lake`: with a stone pickaxe and 16 cobblestone, in a pocket under 2 blocks of stone and a lake 4
deep over all of a lump 33 blocks across but its rim, climb up. It passed 2 of 2 in 4 s ("dug 1
block(s) up into water 4 deep and swam up 6 blocks to the air"); the code before tunnelled 4
blocks east three times, under water all the way, and threw "No safe way up ... and 3 tunnels
aside" after 21 s (2 of 2), as recording 40 did. In a lump 13 across the new code passed 3 of 3
in 4 s, and the code before passed 2 of 2 in 15 and 16 s, by tunnelling 8 blocks east out from
under the lake.

`pond`: `travelTo` the place 60 down and 7 across, from the bottom of a flooded shaft 6 deep under a
pond 7 across and 2 deep, open to the sky, with its banks a step over the water. Recording 40's bot,
back from its death for its portal 120 blocks under a pond, spent four turns in the pond, six
minutes, "No safe way down ... water" each time. The code before failed 2 of 2 at
once: at the bottom of the water the pathfinder found no way out ("boxed in"), and the newer code
that digs down first did the same (2 of 2). Now `toDryLand` swims up first, holding jump, then climbs
onto the bank as a player does, facing it, forward and jump (the pathfinder swims but won't climb out
onto a bank), and counts itself out only on the bank's level, dry, with the bank under its middle,
for 0.3 s. It passed 3 of 3, there in 80 to 85 s in 2 calls (once it slipped back into the pond on
its first step down and climbed out again). Before the last of those conditions, 4 runs of 6 passed
and 2 stopped 4.3 and 4.4 blocks off.

`portal`: `enterPortal` from beside the middle row of a lit nether portal, its bottom row a block
below the bot's feet. Recording 40's bot, back down by its portal after its death, stood there for
three and a half minutes, every try "Found no way there": it made for the nearest portal block, and
no player can stand in a portal's middle row. The code before failed 2 of 2 at once, the same way;
now it makes for the nearest block of the bottom row, and went through 3 times in 3, in 7 to 12 s.

```bash
npm run test:pit-out -- --mode tower
npm run test:pit-out -- --mode ore --far
npm run test:pit-out -- --mode lake
npm run test:pit-out -- --mode pond
npm run test:pit-out -- --mode portal
npm run test:pit-out -- --mode up
npm run test:pit-out -- --mode cave
npm run test:pit-out -- --mode cavex
```

The blaze-spawner arena builds, in the Nether at x/z 7000, a nether-brick floor 31 x 31 with a blaze
spawner on a pedestal in the middle, open on every side under a netherrack ceiling, and starts a bot
10 blocks from the spawner in iron armour with an iron sword, a shield, a bow, 64 arrows and 24
cooked beef. It runs `killBlazes(7)` in turns of 55 s with the reflexes on, waiting for them to settle
before each turn as the agent does, until the bot has 7 rods, dies, or 10 turns are up. The `room`
case roofs the floor over; `below` starts the bot at the foot of a cliff under it.

```bash
npm run test:blaze-spawner -- --case open
```

What it showed, in order. The first run walled in at 10 health, then started the next turn at once,
walked out of its walls, and burned to death (fixed: the harness waits for the reflexes, as the agent
does). The next, opening its shelter's roof to shoot from, died in lava: a lavafall from the
Nether's roof had spread over the floor and the shelter (fixed: the ceiling, and no opening with lava
outside). With the roof opened, the run after killed nothing in 60 s: a blaze that cannot see its
target does not come after it, so they hovered where they were. So the bot now shoots from a window,
as a player does from a bunker (see "fight from cover" in the reflex table). In the first run with
windows, a wither skeleton walked up while the bot shot from one and hit it through it, 20 health to
12 in 20 s, and its withering drove the bot out of its walls to die (fixed: the window shuts when
anything that walks comes within 8 blocks). The next had its window fight cut short by the
fight reflex and was shot alight through the open window while it waited for calm, from 14 health to
dead (fixed: a shut-window reflex; and a blaze shot dead after hitting the bot no longer counts as
something that got in). **The run after that passed: 8 rods in one turn of 141 s, no deaths, lowest
health 7.** From its walls it shot 13 blazes dead in five window fights (3, 0, 3, 5 and 2 kills),
closing the window at 11 health and eating to heal between them, then took the walls down and walked
over for the rods.

It does not pass every time. Two later runs of `open` both failed. The first, on the code before the
blaze-row fixes (one sight check for the shot and the spot to shoot from), got 0 rods in 10 turns
(756 s), lowest health 4.5, no deaths. The second, with them, got 3 rods in 10 turns (704 s),
lowest health 0.2, no deaths. All 3 came in its second turn. It then shot 10 more blazes dead from
its walls in three window fights (6, 1 and 3 kills), but it never went out for their rods. Four of
its turns found it walled in with 3 to 12 blazes about at full health, and it ended each one there.
With a spawner making more, the crowd outside never thinned below the 4 that keep it in.

A grab-prize reflex was tried and dropped: at full health, with nothing that walks within 16
blocks and no blaze within 5, it ran out up to 14 blocks for a blaze rod lying there, taking its
walls down for one. In 10 runs of `open` on its four versions the bot got 18 rods (6 and 4 in the
best two) and died 5 times, against 6 rods and no deaths in 4 runs on the code without it. With a
rod lying outside it left off the window fight, and from inside its walls, seeing none of the mobs
outside, it judged the way clear and came out to the crowd that killed it.

A rule to stay in cover was tried and dropped too: healed to 18 or more, with three blazes within
24 blocks (or a wither skeleton within 12 and another mob near it), the bot stayed walled in, for
up to 5 minutes, rather than come out after 30 s. In 6 runs of `open` it got 8 rods, 7 of them in
one run that ended in three turns before a crowd had gathered, and died once, coming out at the
5-minute limit to 10 blazes and a wither skeleton. 35 of its 45 turns ended walled in, with 3 to 26
blazes outside, and 4 of the runs reached the test's 15-minute limit before their tenth turn: a bot
walled in within 16 blocks of the spawner keeps the spawner making blazes.

So fighting from just out of the spawner's range was tried, and dropped as well. With two or more
blazes out and the bot within 16 blocks of the spawner, `killBlazes` walked back to firm ground 17.5
to 23 blocks from it, near its level, clear of lava and edges, with a clear line to the space over it,
so that no more would come while it fought. In 7 runs of `open` it got 15 rods (9 and 5 in the best
two) and died 3 times, against 14 rods and 2 deaths in 9 runs on the code without it; the walk out
happened in only 4 of the 7 (it is not tried while the bot is walled in). A second
version that also walked out of range before walling in got 5 rods and died 3 times in 6 runs:
in this arena the spots out of range are near the corners of the floor, and a blaze knocked the bot
off the edge there once, and magma cubes caught it there once.

With no bow (`--sword`), a player waits by the spawner behind cover and hits the blazes that come close. `killBlazes` now walls in two or three blocks from the spawner and keeps the walls up as a camp (8 minutes at most, while blazes are about), and the strike-from-cover reflex hits each blaze that comes within reach through a window (see the reflex table). A sword swing does a fifth of its damage before it has charged, about 0.6 s after the last swing or after something else was in hand: 1.2 instead of an iron sword's 6. The hit probe (`test/integration/hit-probe.ts --mob pig|blaze`) holds a mob without AI in a glass pen under a stone roof and times the hits: 6 a hit and 9 a jump hit, with the sword held, after raising the shield, and after a pickaxe dig and the swap back, in every trial once the swing had charged (700 ms or more). Three runs of `open --sword` (12 turns each) on the camp code: the first, before the swing was let charge, had 1 rod 29 minutes in, at 3.6 health with 46 blazes about, when the test's 30-minute limit stopped it. The second killed a blaze in its first turn, then sat in its camp walls for 8 minutes with no blaze in reach; once it came out, the reflexes walled it in again 21 blocks off, `killBlazes` walked it straight back to the spawner past two wither skeletons, and it was dead 14 s later (fixed: no walk to the camp with a wither skeleton within 20 blocks). Nor with zombified piglins about that hit the bot in the last minute: side run 5's bot (unrecorded), walled in by the reflexes after a zombified piglin hit it, was walked out of its walls toward a spawner with 5 blazes and the angry piglins about, and went from 18.5 health to dead in 8 s. Checked by the unit tests only; not yet seen in a run. The third got 5 rods in 12 turns (28 minutes), no deaths, lowest health 4.9, walking back to its camp twice through 32 and 34 blazes at a cost of 2 to 4 health each time, and ended in its walls with 45 blazes in view. It ate 23 of the 24 cooked beef the test gives it, the last 24 minutes in, and its health stayed at 8.8 for its last 4 minutes (the test has no planner to send it home for food, as a game would). A camp fed on blaze fire eats about a piece of cooked beef a minute. A camp within 16 blocks of the spawner keeps it making blazes, and in all three runs the crowd grew to between 37 and 46. Later, on the code before tiny and small magma cubes were let in (see the `strike from cover` row), a run of `open --sword` struck no blaze from its walls in 20 minutes and had no rods: a small magma cube had come by as the walls went up, and any such cube within 16 blocks kept the windows shut. Since then two runs of `open --sword` (10 turns, 20 minutes at most): 7 rods in 5 turns (13 minutes), lowest health 6.7; and 5 rods 18 minutes in, when it walked back to its camp past 46 blazes, fell to 3 health on the way, and the 20 minutes ran out. With 32 snowballs and no bow (`--snowballs`, as recording 67's bot came to its fortress), the code before took the bot for an archer, kept out of camp walls and left the crowd: 1 rod and 0 rods in 10 turns (7 minutes each). `killBlazes` now asks for a bow and arrows before it fights as an archer, so with snowballs it camps as with a sword (none were thrown from the walls, where the reflexes strike with the sword): 2 rods in 10 turns (18 minutes), lowest health 0.3; and 4 rods 9 minutes in, after which it boxed its way out from 21 blazes, came back to camp by the spawner with too few blocks left, opened windows at three blazes it could not shut again, and burned to death in its walls 19 minutes in, the mend reflex failing for want of a block. With few blocks it went worse: four runs of `open --snowballs --blocks 16` (16 netherrack to build with) on that code all burned to death with no rods, at 0.1 to 1.0 lowest health, two of them before and two after the camp was made to ask for 24 blocks. Now the strike-from-cover reflex opens no window without a block in the bag to shut it with, a mob in a cell is hit out of it before the cell's block goes in, a window it could not shut is kept to be mended, and with fewer than 24 blocks `killBlazes` keeps the reflexes' walls as its camp when they stand within 24 blocks of the spawner, rather than walk out of them for more rock, and digs no rock for blocks from walls the bot stands in. Six 16-block runs on that code and the steps to it: 1 rod in 15 minutes, no deaths, lowest health 13, in the reflexes' walls 10 blocks from the spawner; a death 4 minutes in, before walls that far off were kept, after the bot walked out of walls 10 from the spawner with 2 blocks; two runs cut short by their 6-turn limit (32 s and 258 s), no rods, no deaths; and, on the newest code, 0 rods in 15 minutes at 14.4 lowest health in the reflexes' walls 10 blocks off with 54 blazes about (14 swings from them, none a kill), and a death 7 minutes in: walking back toward the spawner from walls in a corner of the floor, the bot fought two wither skeletons by the floor's edge and went over it in a jump for a critical hit, 15 blocks down among magma cubes. Fights now jump for critical hits only with no drop within 3 blocks and step back from an edge (checked by the unit tests only). With the full kit (`open --snowballs`), the same code got 5 rods in 20 minutes, no deaths, lowest health 12.3, against 3 rods in 20 minutes and 3 in 14 minutes (lowest health 5.4) on the code before; with a sword (`open --sword`), 3 rods in 20 minutes, no deaths, lowest health 4.5.

`--way-back N` tells the reflexes, as the agent does, when the food carried (cooked beef, 8 points a piece) is less than N, the points the way back to the portal takes, and from the next turn on walks the bot 60 blocks off, as the planner sends a bot back for food; `--food N` gives N cooked beef instead of 24. It passes with no death, the bot 16 blocks or more from the spawner at the end, and half the way's food or more left when it set off. This is recording 88's death (see the hide row). With 6 cooked beef (48 points) and the way's 40, 10 minutes: the code before, 0 of 2: one never ate more than a piece, so its food never fell short; the other kept its camp walls, set off back 565 s in with 16 points, 307 s after its food fell short. The new code, 2 of 3: two set off back at the start of the next turn after their food fell short, with 32 points; the third was in a fight when it fell short, set off 57 s later with 24 points, and was killed by a wither skeleton on the way.

```bash
npm run test:blaze-spawner -- --case open --sword --food 6 --way-back 40 --minutes 10
```

The `ledge` case is recording 72's camp walk. Its bot, walled in 8 blocks from a spawner and 3 blocks
over it with no arrows left, crafted a pickaxe there: the crafting table went into a nook dug in its
walls and came away with the craft, and with the hole the walls were given up. It then set off for a
spot beside the spawner to wall in, and stood 10 s in one place in the blazes' fire while the
pathfinder thought (its limit), from 20 health to 12 and alight; sent on to the spawner and back to
the walk, it was walled in by the reflexes at 9. The case puts the bot on a bedrock ledge 3 x 3, 6
blocks over the floor and 9 from the spawner, with no way down, no bow, two blazes summoned and the
spawner's first a minute on (wither skeletons are killed as they come, as the arena can stand in a
fortress's bounds and they count with the blazes), for two turns; it passes with no death and health
never under 12. The code before: 1 of 3 (lowest 10.6, 17.7 and 10.9), standing 10 to 11 s on each of
two or three walks that went nowhere. Now a camp walk that is not 1.5 blocks on after 2.5 s, hurt or
alight, stops, and the bot walls in where it stands if that is within 12 blocks of the spawner, as a
camp (fixed: camp walk stuck under fire; scenario old 1 of 3, new 3 of 3, lowest 17.7, 17.7 and 18.4,
each walk stopped 5 s after it began and the bot walled in there). And `keepPickaxe` makes no new
pickaxe in walls while 8 uses or more are left (not seen in the scenario, which carries an iron one).

```bash
npm run test:blaze-spawner -- --case ledge --turns 2
```

The `walkin` case is bench job1239's walk in beside a spawner. Its bot (run 1 of the bench on the
rails commit), after two fights with blazes out of its sight and reach, set off to wall in beside the
spawner, stood 3 s on its spot 2 blocks from it with the walk still going while five blazes a block off
took it from 20 health to 10, burning, dug in at 8 and was at 2 in its hole; two other bots that walked
in so had their walls up in 3 s and got rods. That walk stopped only under 12 health (or 4 below where
it began) or once the bot was stuck in one place, hurt or alight, for 2.5 s (see the ledge case above).
Now it also stops as soon as the bot's feet are on its spot, and
at the first hits near the spawner (2 health lost within 6 blocks of it, where walls can go up), and
the bot walls in there. The case walls the spawner's floor in (an 11 by 11 room, its walls 5 high and
a fence on top), puts two blazes without AI in it round the cage, out of the bot's sight and reach and
fewer than the four it falls back from, counts one such fight already, and sets the spawner's first
four 20 s after the bot comes; three blazes with their AI are summoned beside the cage once the walk in
starts. It passes with the bot walled in from that walk, no death, and health never under 12 from the
walk to the turn's end. The code before passed 1 of 3 and the new code 3 of 3, but not from the change:
of the code before's three runs, one turn was broken off by the reflex for standing in fire before its
walls were up, and in one the spawner's blazes came early, the bot fell back from five and never walked
in. Every walk in, by either, took the bot to its spot at full health (the new code's in 1.8 to 1.9 s),
had its walls up about 6 s after it set off, and left it no lower than 17.1 health. The case did not
reproduce job1239's loss, so neither part of the change came into it (not yet in a live run).

```bash
npm run test:blaze-spawner -- --case walkin --turns 4
```

With `--room 5` the room holds five blazes without AI instead of two, a crowd as recording 85's
was (six), and it passes with no death and no walk in beside the cage with four or more blazes
within 20 blocks of the bot (`--room` 4 or more). In 3 runs each with the spawner's first blazes 20 s
on, the code of 16 December 17:24 walked in among 6 twice, and the new code never: once it left the
spawner by the new rule from 6, once it left from 7 by the old one, and once it held back at walls
the reflexes put up. With `--room` 4 or more the spawner now starts 2 minutes on, so the crowd is the
room's own when the bot comes to choose; in 3 runs each so, the code before walked in among 5 twice,
and the new code never: once it left by the new rule from 5 (and got 3 rods at the next spawner, 70
blocks off), once from 7 by the old one. The other runs of each never came to choose: a spawner of
the fortress round the arena, 30 blocks east, brought the crowd to 7 or 10 first. Every walk in had
its walls up, the blazes without AI out of their cells, and none of the 12 runs ended in a death;
recording 85's walls, refused with blazes in their cells, did not come back here. The new code's
runs went on for 5 turns where the code before stopped at its walk in, and two of them came down to
8.9 and 7.1 health in fights after it left.

```bash
npm run test:blaze-spawner -- --case walkin --room 5 --turns 5 --minutes 6
```

The `bridge` case is recording 73's stall. Its bot, walled in by the reflexes on its own bridge one
wide 13 blocks from a spawner and 10 blocks over a warped forest, with 12 blocks left (the auto-drop
reflex had thrown 142 netherrack into a hole half an hour before, and 64 kept had gone into five
walls and two covered ways), kept those walls as a camp for 8 minutes, where no blaze came within
reach, and then waited in them turn after turn for over an hour at full health, 8 to 12 blazes
about: no rock round them to tunnel off into, and too few blocks for a covered way. Now, with ground
no more than 12 blocks under the walls, it digs out the block it stands on, comes down (at 16 health
or more, and only where the fall leaves 10 or more), digs straight into a covered hole there, and
tunnels off through the rock from it, which gives back blocks to build with (`dropOutOfWalls`); not
onto lava, fire, water or magma, nor where mobs on foot are within 8 blocks of the spot. A magma cube
counts by its size, as it hops slowly and a small one dies at a sword hit: a big one within 6 blocks,
a small one within 3, a tiny one not at all (`groundFoeRange`). The case puts the spawner's room in
the air as in `pillar`, the bot on a bridge one wide 8 blocks under its level and 13 blocks from it,
10 blocks over a floor of warped nylium on netherrack, with 24 netherrack and no bow, and five blazes
about; it passes when the bot ends 16 blocks or more from the spawner, alive. Its first run, with
any magma cube within 8 blocks of the spot keeping the bot up, stayed in the walls 6 turns of 6 (14
minutes, 0 rods, no health lost) for a magma cube by the spot 10 blocks down. With the cube counted
by its size, the next got as far as the dig, and the bot's own guard against digging out the block it
stands on over a drop (on `bot.dig`) turned it down, 3 times in one run and 2 in the next, 0 rods in 6 turns each (fixed: the drop the code has
checked is let through, that block only, for 10 s; a unit test). With that it passed 3 runs of 3: down
and away 26 to 40 blocks from the spawner in 1 or 2 turns (36 to 51 s), lowest health 13 to 14.4, no
rods. The code before stayed in its walls 13.5 blocks from the spawner, 6 turns of 6 (823 s, 0 rods,
no health lost), 2 runs of 2.

```bash
npm run test:blaze-spawner -- --case bridge --turns 6
```

The `perch` case is that stage bot's (see hide): on its own bridge one wide, 7 to 9 blocks over a
fortress floor and 4 over the spawner, it was walled in there at full health each time a blaze came
into sight, 6 turns in a row, and got none of the rods of the 15 blazes it shot from the walls. The
case builds at x/z −7000, the nearest fortress 995 blocks off, a room of netherrack 49 x 49 and 30
high; in it a nether-brick platform 7 x 7 with the spawner (one blaze at a time, every 20 to 30 s)
4 blocks over the floor, and the bot's bridge one wide, 3 blocks over the platform and 10 from the
spawner, a fall of 7 to the floor. Two blazes are summoned in sight, and the bot, in iron with a
sword, a bow and 64 arrows, runs `killBlazes` for up to 14 turns or 10 minutes; it passes with 3 rods
or more and no death. Its first arena, open at the sides at x/z 7000, had a fortress 70 blocks off:
its blazes came over and more spawned in the arena (8 or 9 in view), and lava ran in at the sides.

| Code | Passed | Walled in on the perch | First rods | Rods, lowest health |
| --- | --- | --- | --- | --- |
| before (3f6a389) | 1 of 1 with a result | 2 and 3 times | 343 s (6 at once) and 205 s | 6 when its log stopped after the sixth turn, with no result; 7 in 386 s, lowest 8.2 |
| now | 3 of 3 | never | 17, 53 and 117 s | 7 in 230 s, lowest 13.0; 3 in 10 minutes, lowest 5.4 (in a fight with five blazes on the floor); 7 in 337 s, lowest 8.7 |

So here the code before got its rods too, in the end, once it had come down off the bridge; this
arena, with its spawner's one blaze at a time, did not keep it walled in turn after turn as the stage
bot's fortress did. What the rule changes is the time spent walled in on the perch at full health.

```bash
npm run test:blaze-spawner -- --case perch --turns 14 --minutes 10
```

The `crowd` case is bench job1239's (see `killBlazes`): at x/z −7000 too, a sealed room of
netherrack 97 x 49 and 23 high, a fortress floor 31 x 31 with its spawner at the west end, eight
blazes summoned round the spawner, and the bot just after it left them: the crowd marked as left, the
bot 45 blocks east of the spawner behind a wall of netherrack across the room 30 blocks from it, out
of their sight. It runs `killBlazes` for up to 14 turns or 10 minutes and passes with no death and no
walk back over to a floor within 40 blocks of the spawner, within 5 minutes of its last leaving,
with 2 blazes or more still there.

| Code | Passed | Walks back over into the crowd | Rods | Turns, time | Lowest health |
| --- | --- | --- | --- | --- | --- |
| before (8182a15) | 0 of 2 (its first run was on an earlier form of the check) | 3 (by its log), 2, 2 | 8, 5, 5 | 7 in 377 s, 14 in 600 s, 8 in 842 s | 7.4, 7.7, 8.6 |
| now (8182a15 with the fix) | 3 of 3 | 0, 0, 0 | 8, 5, 2 | 5 in 726 s, 13 in 600 s, 14 in 592 s | 7.7, 8.1, 8.2 |

The new code waited off the crowd once or twice a run (46 and 41 blocks off) until the crowd was
counted gone, then went back in. In this arena the walks back cost the code before little: the
spawner's floor is near, and each walk back was a fight there too. The run with 2 rods spent its last
8 turns walled in or boxing out among 8 to 12 blazes. So the change ends the loop the bench bot was
in; it has not been shown to get more rods.

```bash
npm run test:blaze-spawner -- --case crowd --turns 14 --minutes 10
```

With a crowd of blazes just left at one spawner, `killBlazes` picked the nearest other spawner and
set off for it, however far. Recording 88's bot, by two spawners 105 blocks apart, twice left a crowd
at one and set off for the other, 101 and 73 blocks off; 3 and 5 minutes later, the crowd gone, it
was sent back to the first, 77 and 88 blocks off by then. Over five runs and two benches (jobs 1024,
1043, 1172, 1208, 1276, 1388 and 1421), 11 of 14 such walks never came within 16 blocks of the far
spawner. Now, when the spawner picked is more than 48 blocks off (`FAR_SPAWNER`) and a crowd left in
the last 5 minutes is nearer and under 52 blocks off, the bot goes 40 blocks off that crowd, waits
there for it to despawn (it does with the bot 32 blocks or more off), and then goes back to its
spawner, as a player who knows the way there does. If it finds no way 33 blocks or more off them, it
goes on to the far spawner as before. `--far` adds to the `crowd` case a second spawner on a floor of
its own 100 blocks east of the first, 55 from the bot, the room run on east to it. It passes with no
death, no walk set off for the far spawner, and the bot back within 16 blocks of the first spawner
before the time is up. The check's `--minutes` now also ends a wait for calm that would run past it.
The code before set off for the far spawner 55 blocks off in its first turn (by its log; that
copy of the check had no `--minutes` fix and gave no result line), and in a second run set off for
it twice and was never back within 16 blocks of the first spawner (3 rods). The new code waited off
the crowd instead in three runs out of three, was back within 16 blocks of the first spawner 139,
91 and 61 s in, never set off for the far one, and got 6, 3 and 6 rods in 11, 9 and 9 turns with no
death; the plain `crowd` case with the new code passed too, 3 rods in 13 turns (fixed: since the
code of 17 December 07:42; scenario `crowd --far`, old 0 of 1 plus 1 by log, new 3 of 3; not yet
in a live run).

```bash
npm run test:blaze-spawner -- --case crowd --far --turns 14 --minutes 8
```

The fortress-trail check runs `findFortress('west')` for 150 s at the end of its own tunnel, as
recording 40's bot was, blocked at the end of a tunnel through the Nether's rock: it turned back
along it and went to and fro along one line 190 blocks long for four turns. In the Nether at y 60, at
the first of a few spots with no fortress bricks within 140 blocks, it builds netherrack 97 x 37 x 14,
with a wall shut in it across the way 50 blocks west of the bot and another in a line along the north
side of the tunnel's way, 2 blocks off it; the bot has a diamond pickaxe and 64 netherrack. The code
before went back east along its own tunnel in 3 runs of 3, ending 125, 148 and 162 blocks east of
the start and no more than 7 blocks off its line. Now it turned south into rock it had not searched
in 3 runs of 3, ending 92, 182 and 181 blocks south (48 and 32 blocks west, and 14 east). The walls
were lava then. Once tunnels put a block in lava beside their way (recording 53's fix, in the
`tunnel` row), the bot went through the west wall, a block thick, and on west: 256 blocks on the
code that checks a tunnel's open cells and 405 on the commit before it (one run each). The walls are bedrock now, and it turned south in 2
runs of 2, ending 95 and 96 blocks south (49 and 208 blocks west).

```bash
npm run test:fortress-trail
```

The shooting check builds obsidian pillars on a platform at x/z 5300, puts an end crystal on each and
has the real `shootAt` (the aim used against crystals and the dragon) fire a bow at them: one at the
bot's level 20 blocks out, one on a 20-block pillar 16 out and one on a 30-block pillar 24 out, where
the flat shot hits the pillar's edge and the bot has to lob it. Up to three arrows each; it needs the
console pipe.

```bash
npm run test:shooting
```

Three walking checks with bare hands, as after a death. The climb check puts the bot in a shaft 5
blocks deep (`--depth N`) in a block of stone at x/z 6800 (wide enough for a staircase all the way
up) and runs `climbUp`; `--tool` and `--block` time it with a pickaxe through other rock; `--hop` stands it
off-centre in a 1-deep hole and tries the jump out alone; `--cave` (with `--depth` 3 or more) clears a room 7 wide and 3 high at the shaft's foot and stands the bot on a one-block bump in its middle, side run 17's spot, where no step can be dug from where it stands. The respawn check kills the bot while the
pathfinder is digging down with it at x/z 6900, puts it in a 1-deep hole after the respawn, and
has it climb out and walk 12 blocks on (`--no-kill` skips the death). The bare-walk check sends a
bot with nothing to a log from `--at` (by default the mountain one bot stuck by), and `--no-slow`
turns the slow-dig rule off to compare. All three need the console pipe.

```bash
npm run test:climb-bare
```

```bash
npm run test:climb-bare -- --cave --depth 3
```

```bash
npm run test:respawn-walk
```

```bash
npm run test:bare-walk
```

The bridge-up check builds, in the Nether at x 6000 to 9800 and z 6000, a 5 by 5 basalt island in a
lava lake, a basalt wall on it, and a nether-brick bridge 16 blocks over it on a support beside it, as
round side run 1's bot, and gives the bot a diamond pickaxe, a sword and food but no blocks (peaceful,
with slow falling and fire resistance in case it falls). It then calls `approach` with the bridge's
middle as a floor to stand on, two calls of 55 s, and passes if the bot ends up on the bridge's level,
on the bridge or on a block it put into it, with no death and no health lost; a trace of where the bot
is every half second goes to the debug log.

| Code | Passed | How it went |
| --- | --- | --- |
| before (38a427b) | 0 of 3 | under the bridge in its support at y 62 and 63, and in its floor at y 64, each time saying it had got there |
| now | 3 of 3 | 45, 74 and 62 s: twice the walk went down through the island into the rock under the lava and pillared up the middle of the support with netherrack it dug there, and once it dug its way up inside the support |

```bash
npm run test:bridge-up
```

The eating check puts a bot by day on a test server (Easy, so its food bar drops, with resistance V)
with a sword in hand and cooked mutton in the hotbar or in the bag. It makes the bot hungry (food 14
to 17) with the hunger effect, then has it eat one piece and put the sword back, as the eat reflex
does, 6 rounds of each way and place. It passes if no meal is missed the new way (`eatHeld`).

| Code | Meals that went down | Bites |
| --- | --- | --- |
| before (equip, then one `consume()`) | 12 of 12 (6 from the hotbar, 6 from the bag) | 12 |
| now (`eatHeld`) | 12 of 12 | 12 |

So on a quiet server the bite always goes down, and the change adds no bites there.

```bash
npm run test:eat-bite
```

Out of blocks on the Nether's lava sea, as recording 59's bot was (see `findFortress`): a lava sea
built in the Nether with a one-wide bridge 30 blocks long from a shore of netherrack and 40 blocks of
open lava past its end, two calls of `findFortress('south')` (55 s each), reflexes on. `pillar`: on
top of an 11-block pillar on the bridge's end with no blocks; it passes if the bot gets down with
blocks in its bag. `restock`: on the bridge's end with 11 blocks and a lump of rock 8 blocks up and
4 aside; it passes if the bot never climbs 4 blocks over the bridge near its end and either ends with
blocks or gets 16 blocks past the end. `reserve`: on the shore's edge with 40 blocks and no bridge; it
passes if the bot never has fewer than 12 blocks out over the lava and gets 10 blocks or more out. The
check moves 512 blocks east first if fortress bricks are
within 80 blocks.

```bash
npm run test:pillar-strand
npm run test:pillar-strand -- --case pillar
```

No pickaxe on a long walk in the Nether, as side run 9's bot was (see `travelTo`): solid netherrack,
the bot in a pocket at its west end with no pickaxe and side run 9's bag, `travelTo` 60 blocks east
for 55 s. `stone`: 27 blackstone, 2 sticks, 3 planks, a crafting table. `wood`: no stone, 3 planks,
2 logs, 5 warped stems, 2 sticks, a crafting table. It passes if the bot has a pickaxe at the end
and got 30 blocks or more east, alive.

```bash
npm run test:walk-pickaxe
npm run test:walk-pickaxe -- --case wood
```

A collect left waiting on a drop (see Base skills): a stone floor in the sky with glass round it, an
iron ingot 3 blocks west that can never be picked up (PickupDelay 32767), an oak log 3 blocks east,
and a stone axe. A collect of the ingot is started and left, as a walk given up on leaves one; then
`mineBlock('log', 1)`. It passes if the log is got within 40 s.

```bash
npm run test:stale-collect
```

A crouched step past a corner over a hole (see the edge guard): in the sky at x/z 8600, a stone
ledge three blocks long, a dirt bank two high beside it with its corner at the ledge's north end, a
stone strip north of the bank, and the cell north of the ledge open 21 blocks down to bedrock; the
bot has a stone pickaxe and 19 dirt. `keys`: on the ledge's north block beside the bank, the bot
looks north-east past the corner and holds sneak and forward for 3 s, as the pathfinder does on that
step; it passes if it is still up on the ledge. `walk`: from the ledge's middle, a walk to the far
end of the strip, up to 25 s; it passes if the bot gets there and never drops below the ledge. It
needs the console pipe.

| Code | `keys` | `walk` |
| --- | --- | --- |
| before (f90c5e0) | 0 of 2: fell 21 blocks to 2 health | 2 of 2 |
| now | 3 of 3, held at the edge | 3 of 3 |

```bash
npm run test:corner-hole -- --server-cmd server3/cmd.txt
npm run test:corner-hole -- --case keys
```

Every leg blocked by lava under the gaps round the bot (see `findFortress`): made for the Nether of
the blaze bench world job1254 left on server4, at the east end of run 3's bridge over a basalt delta,
6 blocks over its lava pools (`--at`, by default -199851,67,60206). Peaceful; the bot has a stone
pickaxe, an iron sword, food and 96 netherrack. It calls `findFortress('south')` once, then
`findFortress()` 3 more times, 54 s each. It passes if every call after the first has a fortress in
sight or ends 4 blocks or more from where it began, with the bot never in lava and never dead. With
fortress bricks within 128 blocks, or no floor under `--at`, it gives no verdict. The bench world is
not in the repository; on another world pass a spot like it with `--at=x,y,z`.

| Code | Passed | Blocks each call |
| --- | --- | --- |
| before (f90c5e0) | 0 of 2 | 30, then 0, 0, 0 (about 1 s each), both runs |
| now | 3 of 3 | 35/112/17/9, 46/48/104/4, 48/46/107/4 (47 to 62 s each) |

```bash
npm run test:delta-stall -- --server-cmd server4/cmd.txt
```

The soul sand check builds a spot of a saved Nether world at x/z 9200 and walks the bot from it (see
the step up under Base skills). `--case side10` (the default) is side run 10's tunnels where two meet
over a cave (fixtures/soul10.json), with that bot's bag, a stone sword and no pickaxe: two calls to
`travelTo` toward its portal, passing if they get the bot 8 blocks nearer. `--case rec87` is recording
87's soul sand by a step under a low ceiling (fixtures/soul87.json), with what that bot carried: two
walks to the next point of its trail, two blocks east, passing if both get there. `--trace` logs each
change in what the pathfinder's walk and jump tests say. It needs the console pipe.

```bash
npm run test:soul-stuck -- --case rec87 --server-cmd server4/cmd.txt
```

Towering straight up (see the pathfinder's blocks under Base skills): in the sky at x/z 8700,
y 150, a stone floor 3 by 3 and a walk to the cell 8 blocks straight up over its middle, which only
building gets to, with 32 dirt. Each round clears the pillar and gives the walk 25 s; it passes if
every round gets to the top. It prints each round's time and how many times the pathfinder started
over on a failed placement; `--trace` logs every placement with where the bot stood, and each new
plan's first steps. It needs the console pipe.

| Code | Rounds up | Failed placements a round |
| --- | --- | --- |
| before (858bfdd) | 1 of 6, in 24.8 s | 5 to 28 |
| the tower block's wait and snapped look alone | 0 of 8 | 10 to 30 |
| now | 5 of 5, in 3.8 to 8.2 s | 0 |

The trace of the code before showed what was going on: every placement the server turned down was
made with the jump key up, the bot standing in the cell its block went into, the plan's step aside
dropped; the wait for the feet alone did not help, and keeping planned blocks out of the cells the
bot starts in did. The checks that build or climb as they walk (`pit-out`, `far-up`, `step-shaft`,
`climb-bare`, `corner-jump`, `corner-hole`) still pass, one run each.

```bash
npm run test:tower-place -- --server-cmd server3/cmd.txt
npm run test:tower-place -- --rounds 5 --trace
```

### Timelapse

`npm run timelapse` records one run as a video: the viewer with the chase camera in headless
Chromium, two pictures per second of real time, played at 60 frames a second (×30), with an overlay
showing the milestones, the current plan, the last action, health and food, and title and end cards.
The inventory is drawn too, as the player sees it, with the game's own pictures (the textures
prismarine-viewer ships): the hotbar with the slot in hand, the hearts, food, armour points, air
bubbles under water and the experience bar over it, and beside it the inventory window, with the
player in the armour it wears, the armour and offhand slots, the bag and the hotbar. Tools, food
and other flat items are their item pictures; blocks are cubes seen from above at an angle, as in a
slot; worn tools have a wear bar and stacks a count. An item the game draws as a model with no
plain picture (a chest, a skull) is a short label. `--no-inventory` leaves it all out.
Ctrl-C (or SIGTERM) ends the run after the current step and still makes the video; a second one quits
at once, without the video.
It needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`; a global
install is found too) and ffmpeg. Each recording is a new player with its own data folder, and the
video goes to `data/timelapse-<time>.mp4`.

```bash
npm run timelapse -- --spread 1500 --day --until water_bucket
```

```bash
npm run timelapse -- --provider claude-agent-sdk --day --until iron_pickaxe
```

The default provider is the scripted one (no Claude usage); the second command records Claude
playing, on your subscription. Other options: `--tp="x y z"` for the start, or `--center="x z"` to
spread around another point than 0,0, `--interval` and `--fps`
for the speed, `--size 1920x1080`, `--out file.mp4`, `--keep-frames`, and `--from <milestone>` with
`--give "item n, ..."` to record one late stage (the title card says the items were given). Chromium renders the world on
the CPU (SwiftShader), but only when it takes a picture: about a third of a core here.

`scripts/timelapse-page/build.py <run-dir> <video.mp4> <out-dir> [timelapse.log]` turns one
recording into a small web page with the video, the split time of each milestone and the run's
numbers (`TL_COMMAND`, `TL_NOTE` and `TL_CAVEAT` in the environment add the command and notes).

### Results (stage 5)

Each late stage run on its own with the scripted provider (no Claude usage): a new player starts at
that milestone, in the right dimension, with the kit a player would have by then (`--from` and
`--give`; the dragon runs also get a bow, arrows and snowballs), one run per line unless it says
otherwise, up to 25 turns. Every miss was looked into, and what stopped it was fixed before the next
batch; the fixes are in the last column.

| Stage | Reached | What stopped the misses, and the fix |
| --- | --- | --- |
| Obsidian (cast with two buckets) | 7 of 13 runs; the last 3 of 3, in 5 to 14 turns | All about filling the lava bucket: it stayed empty (its reach, and the tool data: fixed), and lava pools seen from a shore were out of reach (fixed). One miss found only deep lava lakes with no dry spot to stand beside within its 25 turns. Then two runs on fresh ground with the old code: at recording 25's spot, 8 turns; on a frozen lake, none in 25 (every way down said "water below" through the ice, and each walk to the lava under it failed at once). Fixed: ice counts as water when it looks for dry land to dig from, a snow layer or grass over the ground counts as room to stand, the tunnel bridges water at its floor, and it digs to lava more than 4 blocks down rather than walking. With that, 3 of 3: recording 25's spot in 8 turns again (6 minutes), the frozen lake in 14 (7 minutes) and a random spot on a mountain in 5 (3 minutes) |
| Nether portal: build, light, walk in | 1/1 | |
| Gold helmet (from a room dug at y -55, three places over 4800 blocks apart) | 3/3, in 5, 3 and 4 turns, no deaths | The first mined its gold and left it smelting; three turns of "gold ingots so far", each gaining raw gold or ingots, counted as a plan going round, and the rethink took it 58 blocks up out of the mine and away from its furnace (fixed: a failure that still gains ore or ingots is progress; and stuck down a mine, the stand-in tunnels on rather than climbing out). It got there all the same, through a trial chamber it dug into |
| Stronghold, End portal, into the End (from 350 blocks out) | 2 of 3 (a fourth hit a full server) | Missed the portal frames by searching too small a range (fixed); 8 turns in the last run |
| Stronghold and End portal (1300 to 2100 blocks from the stronghold, 12 eyes, up to 40 turns) | With the search a player makes (`findStronghold`): none of 2, then 3 of 3, in 16 to 23 minutes, 18 to 33 turns and 2 to 6 throws, with no deaths. The search before it, at one of the same places: none of 1 | The first two found the stronghold after 2 throws each, in 16 and 14 minutes, then the End portal plan threw a TypeError every turn (fixed). Of the three after, one stood 3.5 minutes on a lake's bank (fixed: see the lake checks under Testing); in the other two no leg along a line was stopped by water (the new crossing, `lineLeg`, was never called). Two eyes were left lying, one on water and one where the walk to it ran out of time. The search before, at the second one's place, found the stronghold in 20 minutes with 5 throws, and its 40 turns ran out in the portal room |
| Blaze rods (7) | 0 of 40; then 2 of the next 10, and 1 of the 2 after (7 rods in 14 turns, no deaths): the first with the bow and the new fight code (7 rods in 17 minutes, no deaths), and one with the shooting from where the blaze is in sight (7 rods in 9.5 minutes, 17 turns, no deaths); then none of 2, and 1 of the 2 after (7 rods in 13 turns, no deaths); then none of 2, 1 of the 2 after (7 rods in 14 turns, no deaths), and 1 of the 2 after that (7 rods in 11 turns and 7 LLM calls, no deaths); then none of 1 (3 kills and no rods: it gave up on both of its spawners in turn), and 1 of the 2 after (7 rods in 13 turns and 7 LLM calls, no deaths); then none of 2 (no rods from 4 kills and 3 deaths, and none from 7 kills with no deaths); then none of 4, with no deaths, and 3 rods from 32 kills, 31 of them over ground: a blaze drops a rod half the time, so most rods were left lying where they fell (fixed: between fights, with health 14 or more, not alight and no blaze within 5 blocks, it runs over for a rod it can see within 20 blocks); then none of 3 (no rods, with 10, 15 and 1 blazes dying near it, and one death: see the last column) | Early runs died on the way or to fireballs and lava (fixed: no chasing flyers over lava, fighting from firm ground, stepping under blazes, digging in to rest, the shield raised against them, fleeing two at once). By the last batch a bot killed about six blazes losing 0 to 4 health each and held 3 rods at once. Then it died to a wither skeleton it stood beside for seven seconds without a swing (mineflayer-pvp had stalled: fixed). Another came back from its death unable to walk anywhere (a dig cut short by the death: fixed). In the next batch one stopped running from a blaze 13 blocks off, still in its sight, and burned (fixed: a blaze or ghast in sight counts until it is 22 blocks off or out of sight, and it hides from a volley); another ran from a swarm of magma cubes into a blaze and a wither skeleton (fixed: the flee looks where it runs). In the batch after, one was left at the end of an old netherrack bridge over lava with no blocks, fire on the bridge behind it (fixed: it digs netherrack for blocks before setting out and before bridging on, and punches out fire in its way); the other went back to fight at 3 health and burned (fixed: it backs out of the blazes' range and heals to 18 first). In the next batch one had 4 rods in 3 minutes and never died, but the four blazes it killed after that dropped none it could reach (rods drop half the time, and some fall into the lava below the bridges); the other took on a blaze at 14 health while alight and ran only at 7 (fixed: alight in the Nether counts as 4 health less). In the batch after, one had 2 rods and no deaths but gave up on its spawner after 10 s each time, when spawns come 10 to 40 s apart (fixed: it waits 40 s); the other died to a wither skeleton. Of the four runs after that, one burned fighting a blaze; one was pinned on a nether-brick bridge by three blazes after the hole it dug for cover came open again at once (fixed: on a bridge it walls itself in with blocks, roof and all, and stays in while a blaze or ghast is within 20 blocks); one walled itself in with two gaps left and was shot through them (fixed: footings under the walls first, and only a box with no gaps counts); the last killed blazes beside its spawner and walled in again and again until eleven blazes were about, then burned (fixed: with four or more within 16 blocks it falls back out of their range and takes on the ones that follow). Of the next four, one killed seven blazes and had 3 rods, then walled in with a wither skeleton beside it and died (fixed: it fights a wither skeleton within 8 blocks first); one stood 26 blocks over its spawner for 15 minutes (fixed: it digs down to a spawner straight below, and tries another after two misses); one had 6 rods, walled in under four blazes at 13 health and burned (fixed: no walling in with four or more about; it falls back instead); one burned. Neither of the two after that died, and neither got a rod. One, 30 blocks under a fortress, spent its 25 turns alternating a 1-second `killBlazes` failure with a walk (fixed: it goes up or down to the fortress floors); the other took its 25 turns getting down to a fortress 30 to 40 blocks below, walling in from blazes on the way and losing 7 to 9 health each time while 12 blocks went up (fixed: the wall facing the blazes first, then the roof), and ended out of blocks on its own bridge 33 blocks over the fortress (fixed: it digs netherrack for blocks before setting off down, and digs stairs down where the pathfinder finds no way). Both of the next two died. One, by a spawner with seven blazes, gave up running after 2.5 s, before it would dig through the wall it was stuck on (at 3 s), and burned without moving a block (fixed: it digs after 1.2 s of not moving, gives up at 3.5 s, and walls in once a run has failed); the other had 3 rods, then ran from eight blazes for 12 s, 4 blocks in all, from 11 health to 0 (fixed: a run that has cost 4 health in 2.5 s, under 14 health, stops and walls in). Of the next two, one had 6 rods, the most yet (7 are needed), with no deaths, then spent its last seven turns among magma cubes and ended one rod short; the other, at 11 health, fought two wither skeletons at once, went from 11 health to 3 in five seconds and burned (fixed: under 14 health a pair is not a fight; it builds up three blocks, out of their reach, and hits them from there). Both of the next two died. One built that pillar, was hit while building it, took the hit as a breach and ran down off the finished pillar into the pair (fixed: only a hit after the pillar is done counts); the other had 5 rods when two wither skeletons pressed against it so it could not place the first block, then ran and fought and went from 18 health to 0 (fixed: it knocks back a mob standing where the next block goes before placing it). Of two without a bow, one died to wither skeletons and got no rods, the other killed 3 blazes and got 2 rods: most of its fights ended with the blaze still 14 to 20 blocks off, out of sword reach (fixed: the fight shoots a blaze out of reach with a bow, and the bow is now made before the Nether). With a bow and 64 arrows, both had 4 rods within minutes. Then one fell back from four or more blazes over and over without a kill (fixed: it falls back once a minute at most and holds its ground after), gave up on both spawners and went looking for a third (fixed: a spawner it could not reach is tried again after 5 minutes); the other died to one wither skeleton beside the spawner, swinging once in 12 s (fixed: the fight hits by hand whenever nothing has swung with the mob in reach for 1.5 s). With those fixes, one bot had all 7 rods in 17 minutes, without dying. The other stopped to rest at 10 health while still alight, lit again and again by fireballs from blazes it could not see, and burned to death eating (fixed: alight in the Nether and losing health with nothing in view, it walls or digs itself in out of sight). Of the next two, one had 4 rods, then stood with the bow facing a wall the blazes were behind (fixed: it steps to where the blaze is in sight before shooting); the other built its pillar from a hole a block deep, still in two wither skeletons' reach, and died (fixed: the pillar goes up over their heads), then, respawned, swam out to sea (fixed: at sea it looks further for land). With those fixes, one had all 7 rods in 9.5 minutes without a death; the other had 6 in 40 turns, also without a death, but spent turns walking between two spawners 90 blocks apart, and many of its fights ended with neither side hurt. Then the old fight and the new one side by side at a set spawner, 8 turns each. With the spawner well above the bot, the old code stayed below and got no rods; the new one climbed up to it, met three wither skeletons as well as five blazes (a real fortress was beside it), walled itself in, built up, killed the three from the pillar and lived at 1.2 health, with no rods: eating to full while withering took it back up to 12. With the spawner in the open, the old code had 4 rods (lowest health 0.8) and the new one burned: lava crept up to the box it had walled itself into, and taking the box down opened the wall onto it (fixed: a wall with lava behind it stays up, and escaping lava, it digs through a wall in its way). Of the next two, one had all 7 rods in 14 turns without a death; the other burned fighting a blaze, came back with nothing beside a mountain and spent its last 8 minutes all but unable to walk: every plan went through the rock, dug by hand (fixed: rock too slow to dig with what the bot carries is no way through; see walking above). Both of the next two died: one to a wither skeleton beside it while it went for a blaze (fixed: a wither skeleton in reach is the first target), the other to three zombified piglins after an arrow meant for a blaze hit one of them, in eight seconds (fixed: the bow holds its shot while a zombified piglin, piglin or enderman is in the line of fire; and, since a fortress run on b1f098f where the bot shot at blazes 22 to 30 blocks off with zombified piglins about, one of them attacked 1 to 3 s after a shot during a walk through the fortress and two more chased the bot, burning, to its death 30 s later, also while one stands in the open up to 24 blocks past the target and within 1.5 blocks of the line carried on, where a miss flies; the debug log now names each such mob the bot hurts, which that run's log could not show). Of the last two, one had all 7 rods in 13 turns without a death; the other had 3 rods when a blaze's fireball set the fortress ledge alight under it, and the reflex that steps out of fire stepped it to the nearest free spot, at the brink, and over: 46 blocks down (fixed: out of the fire to a spot away from an edge, sneaking where it must step near one). Neither of the next two got its 7. One had 5 rods, walled itself in at 11 health with a blaze close by, and was shot to death in its box (fixed: a blaze at arm's length is fought, not walled in with). The other got none in 30 turns without a death: it fought with the sword only, and the blazes stayed out of its reach (fixed: the fight shoots a blaze or ghast out of sword reach). Of the two after, one had all 7 in 14 turns without a death; the other walked off its pillar into lava (fixed: the bot crouches at the edge of a deep drop, whatever is moving it). Of the last two, one had all 7 in 11 turns, with 7 LLM calls and no deaths. The other stood 20 s on a roof one block thick over a fortress, while the pathfinder looked for a way down to the floor 22 blocks below; the netherrack under it went, with 2 damage, most likely an explosion (the log names no cause), and it fell (since then that walk gives up after 14 s). Respawned in the Overworld, it was blown up by a creeper while mining in a pit one block wide. The next got no rods in 30 turns: tunnelling toward a spawner 68 blocks off, it stopped 43 blocks short where both ways toward it were shut, gave up on that spawner and then the other in under a second each, and spent its turns walking the fortress (fixed: it goes a few blocks to one side and on toward the spawner). Of the two after, one had all 7 in 13 turns; the other, with 4 rods, fought two blazes at 14 health while alight, walled itself in only at 8, and burned to death inside (fixed: two blazes at under 14 health, or one at 12 or less, is a volley, and it walls in at once). Of the next two, one shot three blazes dead from 25 blocks, then stood eating, alight, from 9 health to dead: with no blaze within 24 blocks, the hide had no plan where no hole could be dug, so it never walled in (fixed: burning down, it walls in whatever the distance to the blazes). Respawned at sea in the Overworld, it came up for air, then stood still for 18 s while the pathfinder found no way to a bank, sank to the bottom and drowned (fixed: it treads water while the way is worked out). The other killed 7 blazes 19 to 28 blocks off without a death and had no rods: none were fetched, and the log does not show where they fell (a rod that drops over lava burns, so since then, with a bow, it shoots a blaze over solid ground first, and one over lava only within 14 blocks; where each blaze died now goes to the log). The next, on the code of 12 December 13:50, killed 7 blazes and had no rods: 3 died over lava or a drop, and where 2 of the others died, over ground, there was no drop (a blaze drops a rod half the time). It had bridged the lava sea at y 89 to a fortress 14 to 26 blocks below, with a deep drop on every side, and burned to death there with too few blocks left to wall itself in (fixed: the fortress search keeps between y 50 and 78, and a call goes back for the drops of kills in the call before, which a turn that ended right after a kill left behind). Respawned at sea, it drowned 12 minutes later, stuck for 10 of them under a stone overhang at the foot of a sea cliff; that spot is now a reflex scenario, which the current code gets out of (see the reflex row). Then, with walls to shoot from (the bunker with a window), none of 2. One had 6 rods from window fights that killed 4, 1, 2 and 2 blazes, then went 18 blocks for a rod with a blaze about 6 blocks off and was hit from 20 health to 11 and set alight (fixed: it goes for a rod only with no blaze within 10 blocks and none in sight within 20, and turns back at the first fireball). Alight on soul sand, it could neither wall in nor dig in: soul sand is 7/8 of a block high, and every shelter was planned a block too low (fixed). It ran, and burned to death. The other had 3 rods from window fights that killed 5 and 1, and burned to death inside its walls by the spawner, from 19 health to 0 in 34 s with no reflex acting; two of the wall cells were most likely the fortress's fences, which mineflayer counts as full blocks (fixed: a cell counts as walled only if it seals; a fence in one is dug out and the block put in; a new mend-box reflex fills any gap that opens). With those fixes, none of 2 again. From the same valley spot, the bot killed 8 blazes in three window fights (2, 3 and 3) and had 5 rods by its seventh turn, then burned to death in its walls: after the third fight a blaze hovered in the window, so the block would not go in, and then a fireball's fire stood in that cell, which the placing code did not count as free. It burned from 11 health to 0 in 18 s (fixed: fire takes a placed block as air does, and a mob in the window is hit out of it first; a new reflex scenario sets fire in a wall cell). The other spent all 30 turns on a ledge 35 blocks over a fortress it could see, digging down finding a deep drop on every side 53 times (fixed: it builds down, putting a block under the one it stands on and digging that one out, a block at a time). Run again with those fixes: from the valley spot, 7 rods in 10 turns with no deaths, but 5 of them were the earlier run's, still lying where it had died (the chunk was unloaded, so they never despawned); it killed 8 blazes itself, 5 of them in one window fight at a second spawner after it left the first with 12 blazes round it, and got 2 rods of its own. The other began about 65 blocks from where the ledge run had stood, beside the fortress, so building down never came up, and it got none: at 13 health with two blazes on it, one 0.3 blocks off, it ran instead of fighting (it had been swinging with the bow and then the pickaxe in hand), onto a fungus canopy, and a fireball knocked it 19 blocks down to its death (fixed: the sword goes back in hand before every swing, and a close pair of blazes is a fight; see the blaze-pair-close scenario). It respawned at sea, where its last 24 turns went on trying to make a stone pickaxe again, and never did. Run again from the ledge, it built down 34 blocks to the fortress in its first turn, then went its 30 turns with no deaths and killed 10 blazes, but came away with 1 rod. From its walls by a spawner, through a window one block high with the blazes high up, its arrows hit the block over the window: 35 shots for one blaze in one fight, and its 64 arrows were gone 9½ minutes in (fixed: a shot whose arc a block would stop is held). Most of its kills came while no call to the blaze skill was running, a reflex having stopped it, so their rods were never walked over to (fixed: those deaths are noted for the next call). It ended the run at 8 to 10 health, resting on a bridge while a blaze further off kept setting it alight, each turn cut short by the eat reflex (fixed: it stops resting where it is being hurt and backs off further, and eats as it rests). **Run again from the ledge with those fixes (all but the last), it had all 7 rods in 9 turns, 5½ minutes, with no deaths**, the first time this stage was passed on rods of its own: it built down 34 blocks in its first turn, and 10 blazes died near it, 8 of them while no call to the blaze skill was running, which it now walks over to. It held one shot for a fortress fence in the way (fixed: a block's shape is checked, not its whole cell; an arrow goes past a fence's post). With all those fixes, run at the spawner at 60, 560 and at the valley spot, 30 turns each, it got 6 rods and 2, with no deaths. At 60, 560 its last five turns were walks between the fortress's two spawners, 60 to 95 blocks apart, killing nothing. At the valley spot 14 turns were broken off at its walls: walled in by the hide reflex with blazes about, the blaze skill backed off through them and the mend-box reflex sealed them again (fixed: walled in by the reflexes with 4 or more blazes about, it waits there while they fight from the walls). And it sat walled in at 7 health for 4½ minutes without eating, a blaze by the wall counting as a fight (fixed: it eats walled in). **Run again at the valley spot with those two fixes, it had 8 rods in 9 turns and 5½ minutes, with no deaths**, eating three times in the fight at 13 to 16 health; at 60, 560 it had all 7 in 18 turns and 16 minutes, also with no deaths. There it stood 25 s by a blaze 3.4 blocks off without a shot or a step: the fight and its search for a spot to shoot from judged sight along different rays, so the spot found was the one it stood on, from which it saw nothing (fixed: both go by the same check, from the bot's own eye) Then none of 3. A benchmark run on the code before the faster tunnel, started by a spawner, sat walled in for 9 of its 12 turns with 7 to 12 blazes about: 10 died round its walls, 2 to 9 blocks off, and it had no rods, their rods lying outside walls that never came down. Of two runs with the faster tunnel at the known fortresses, 25 turns each, one saw 15 blazes die round its walls, most 4 to 7 blocks off, and had no rods either, and its window was shut 83 times in 18 minutes for a zombified piglin that never turned on it; the other died in its third turn, having gone 20 s without a swing at a magma cube 5 to 7 blocks off that it could not get at while two skeletons shot it from 20 health to 12, and then burned to death running from them (fixed: walled in at 18 health or more, it dashes out for a rod lying within 8 blocks and back in; a neutral mob shuts the window only once it has turned on the bot; and in a fight a hit on the bot counts as progress only from the mob being fought). With those fixes, three runs of 25 turns from beside the two known fortresses and a third spot: one had all 7 in 11 turns with no deaths, dashing out of its walls for rods 5 times; one had 1 and died (out of its walls and then a hole at full health into 7 blazes: see `killBlazes`); one died in its third turn, knocked off its own tower into the lava (see hide). Both respawned at sea at 0, 0 on the test server and spent their last turns there (fixed: walls on a one-wide perch with a blaze or ghast in sight; tunnelling off from a crowd round the walls or hole). Three more runs with those fixes: one had 5 rods in 25 turns with no deaths, tunnelling 24 blocks off from 17 blazes round its hole on the way; one died on a bridge one wide when its perch walls came down 30 s after they went up, a ghast 23 blocks off; one died in its walls to a blaze that came into the gap left by a dash for a rod (and was cut off at turn 24, after the death, when another test job stopped its server) (fixed: perch walls stay up while a ghast or blaze is near; a mob in the shelter is fought). Three more runs of 25 turns with those fixes, none of which died: one had all 7 in 21 turns; one killed 4 blazes with the bow from 17 to 25 blocks off and picked up no rod; one had 4, dashing out of its walls for rods 3 times, but all 8 of its tries to tunnel off from the blazes round its walls (5 to 14 of them) were stopped within a second by the mend-walls reflex, and it spent its last turns in its walls (fixed: see mend walls) |
| Ender pearls (12) | 1 of 15: **the fourteenth had all 12** in 29 turns with no deaths; the fifteenth had 10 in its 30, also with no deaths. None of the 7 after (12 to 30 turns); the most 9. Then 1 of 4 in 30 turns: all 12 from 14 kills, no deaths; then 1 of 2 (all 12 in 21 turns, no deaths) and none of the 4 after (the most 6, from 7 kills); then 1 of 3 (all 12 in 30 turns, no deaths; the others 9 from 18 kills, and none) and none of the 2 after (6, and 3 before a death); then none of 2 (1 pearl from 5 kills before a death, and none); then none of 2 (no pearls, no deaths); then 1 of 2: **all 12** (13 from 17 kills) in 27 turns with no deaths, and 3 from 4 kills in the basalt deltas, no deaths; then none of 4 on the code of 16 December (2 from 2 kills and 4 from 10 in the warped forest, none from 2 kills on an Overworld night, and none at a spot that turned out to be a crimson forest, stopped by hand after 14 minutes), no deaths | Falls in the Nether: the last one off a pathfinder bridge 37 blocks up (fixed: no bridging over drops). After a death in the Overworld by day there are no endermen about and no portal to go back through. The next one, fighting an enderman on a ledge, was knocked into the lava sea (fixed: `attack` steps onto firm ground first). The next kept leaving the warped forest it stood in to look for endermen elsewhere (fixed: it walks about inside the forest), had 4 pearls, and then stood in a fire block eating until it died (fixed: a leave-fire reflex). The next stood on a ledge 50 blocks up on its way to a forest and an enderman knocked it off (fixed: in the Nether paths keep off cliff edges, and the footing check sees a drop under the bot's own feet). The tenth walked over to endermen out of reach and hit the calm ones it could not stare at: 2 kills and a pearl in 10 minutes, then a fall of 10 blocks into the lava sea (the log doesn't show why) and, respawned by the sea in the Overworld, a drowning at the bottom of a 2-deep shore just after coming up for air (fixed: it treads water until its air is full before walking the bottom to the bank). The eleventh, fighting an enderman at 13 health when a second joined, went to 0 in six seconds; running is no use against them, as they teleport (fixed: once one turns on it, the bot digs a pit three deep with a tunnel two high off its bottom and fights from the tunnel's end, where an enderman, three tall, cannot follow and drops into the pit, out of its own reach and in the bot's). The twelfth killed three endermen from that nook without losing any health and had a pearl, then, walking to another, died to an enderman it had marked as out of reach, which had followed it and was hitting it (fixed: an enderman that hits the bot is always a target). Respawned by the sea in the Overworld, it swam toward a tree it saw 81 blocks off and burned to death at the shore: lava lay in the next block, and the edge of its body was in it while its centre was not, so the escape-lava reflex never fired (fixed: lava anywhere in the body's box counts, as the server counts it). The thirteenth was boxed in to the east and spent all 25 turns there (fixed: the search turns to another heading when one gets nowhere). The next two fought from the nook and lost no health to an enderman there. Both stared endermen down from up to 48 blocks off (one turned on the bot from 46.6 blocks after a 0.9 s look), and walked up to the ones they could not stare at. The fourteenth had all 12 pearls; the fifteenth had 10 from 21 fights. For a few turns an angry enderman stood on the ground right over the nook's tunnel, out of reach both ways, and never came down into the pit (fixed: after 5 s of that the bot steps along the tunnel to the edge of the pit, which draws the enderman down into it, and goes back to the end the moment it drops in). Of the next two, one fought in the open 28 times, with no room for a nook where it stood, and had 1 pearl (fixed: it steps to the nearest room for one within 6 blocks); the other spent its 30 turns failing to get to a warped forest 123 blocks off and had none (not yet understood). A 12-turn check after the fixes had 5. Of two 20-turn runs, one had 6 and no deaths; the other had 6, then counted itself in a nook it had dug before and which had since been broken open, was caught in the open by another enderman and died, losing the pearls (fixed: the bot is in a nook only with a floor under it, an old nook is used only while nothing in it has changed, and an enderman-nook reflex digs one when an angry enderman comes at it with health 14 or less). Of the last two, one had 5 and no deaths; the other had 9, then met two endermen where the floor was too thin for a pit (a cave under it). It fought in the open from 19 health to 8, then built a three-block pillar in a dip with a block a step higher beside it. An enderman 1.3 blocks off still reached it on top (most likely from that block), and it died, losing the 9 (fixed: against an enderman the pillar also clears the ground beside it). Of the next two (20 turns each, with the hillside nook), one had 10 from 20 kills and no deaths. The other had 5 from 9 kills, then, walking up to a calm enderman, was hit by another from 20 health to 13 over 4 s without turning on it; dug its pit at the top of a slope, where that enderman stood on the lower ground beside the shaft and kept hitting it (13 to 6); ran, which is no use; and at 3 health could not build up, as the enderman stood in the cell the pillar's first block goes in. It died, losing the 5 (fixed: a walk up to one stops as soon as another turns on the bot; a pit is dug only where the shaft is shut in round its lower half; and an enderman that hits the bot up its pillar makes it build the pillar higher, to five, out of its reach. A hole where the enderman stands in the pillar's first cell was tried, and killed the bot every time: the enderman drops in after it). The next two 20-turn runs, one at the spot of that death, had 7 pearls from 12 kills and 9 from 19, with no deaths. Of four 30-turn runs after that, two at each warped forest, one had 7 from 16 kills and no deaths; the two at the forest by a bastion were each killed by a piglin, one with 7 pearls, the other fleeing at 8 health and chased down (fixed: a gold helmet before the Nether, which piglins leave alone, now a milestone of its own); the last had all 12 from 14 kills on its 30th turn, with no deaths. Of the next two, one had all 12 in 21 turns with no deaths; the other was killed by a piglin brute by a bastion (fixed: the flee marks the place, and the pearl search turns away from it). Of the two after, one had 1 pearl when two endermen came at it; it kept digging its nook while they took it from 20 health to 7, then could neither run nor build up, and died (fixed: the dig stops once the bot is hit hard, and it fights back); the other had 6 from 7 kills and no deaths. Of the last two, one had 2 from 2 kills and no deaths. The other sprint-jumped across a crevice in the basalt deltas, and the pathfinder, counting the far side reached in mid-air, stopped it dead over the crevice: a fall of 27 blocks (fixed: a jump that passes over a drop deeper than the bot may fall is refused). Of the next three, none of which died, one had all 12 in 30 turns, one 9 from 18 kills, and one none. Of the two after, one had 6 and no deaths; the other, with 3, walked up to an enderman 33 blocks up on the caps of huge fungi and fought it in the open from 20 health to 7 (no room there for a nook, a hole or a pillar), ran, and died (fixed: standing on a fungus cap it leaves calm endermen alone, and where no nook, hole or pillar fits it walls itself in with blocks an enderman cannot take out). Of the next two, one had a pearl from 5 kills when, a second after its sword hit an enderman, a zombified piglin turned on it; minutes later three of them and an enderman took it from 14 health to dead (fixed: a sword's full hit on the ground also hits whatever stands within a block of the target, so the bot holds a swing that would catch a zombified piglin, piglin or calm enderman, up to 2.5 s). The other, in the basalt deltas, set off for a warped forest 69 blocks off hundreds of times a turn for five turns, each walk ending where it began (fixed: a forest it finds no way to is left for 10 minutes). Of the next two, on the code of 12 December 13:50, neither had a pearl, and neither died. One, in the basalt deltas, killed nothing in 30 turns: after a dozen empty walks about a small warped forest it travelled on 40 blocks, and the nearest forest was then the same one, so it went back and forth over it for 15 turns (fixed: a forest walked over a dozen times with none found is left for 10 minutes, 48 blocks round). The other killed 7 and had no pearl. It walked through the spot of one kill 3 s later and picked nothing up, so that one dropped none; the log does not show the others' drops (the hunt now logs what lies near each kill; 20 endermen killed by command on the same server dropped 12 pearls). It also stared at endermen it could no longer see, 2 s each and 5 more waiting (fixed: a stare stops once the enderman has been out of sight half a second). Of the two after, on the code of 12 December 14:40, the one in the warped forest had all 12 (13 from 17 kills) in 27 turns with no deaths; its log shows each pearl picked up after the kill. The one in the basalt deltas had 3 from 4 kills in 30 turns, no deaths: 24 of its 30 turns killed none, spent going between warped forests and walking up toward endermen 3 to 33 blocks above it (28 such walks). Of the next four, on the code of 16 December 09:15 (the first two) and 10:23 (the other two), none had all 12 and none died. On the earlier code the bot in the warped forest had 2 from 2 kills, and the one on an Overworld night killed 2 and had none. On the later code the one in the warped forest had 4 from 10 kills in 30 turns (9 in the hunt, 1 by the fight reflex). The hunt's log of what lay near each kill shows no pearl at five of its kills; at one a pearl lay 15 blocks off and 8 down in a dip, past the 8 blocks the pick-up looks round a kill, and the run ended with it still there (fixed: after each fight a pearl lying 8 to 24 blocks off in plain sight is fetched, once each, at health 12 or more with no angry enderman within 16; unit test; not yet in a live run). Much of its second half was spent among cliffs, with endermen 10 to 50 blocks above or below it out of reach, no floor for a pit, and a forest 15 blocks off it found no way to. The fourth was set at a spot taken for a second warped forest, which was a crimson forest (75 crimson nylium blocks sampled in a box round it, no warped). It found no warped forest within 128 blocks on any turn, travelled some 550 blocks west into the basalt deltas, and was stopped by hand after 14 minutes. Its log also showed a perch-walls reflex stopping its travel leg, after which the search logged "no way on" for all four ways in the same second (fixed: a walk stopped with the whole action ends the search there, as do 12 other walks in the pearl hunt and the blaze stage that went on after a failed walk; unit test; not yet in a live run) |
| The dragon | 1 of 9; then 1 of 1; then none of 1; then, with hits held to a player's reach, 1 of 3; then, standing only right under its middle, 9 of 10 | An enderman killed a bot during an 8-second freeze (fixed: block searches); the dragon's breath, on a tower by a caged crystal and at the fountain (fixed: breath checks sized to the cloud, a leave-breath reflex, waiting outside the perched dragon's breath, backing off to heal at 10 health). In the last two runs it destroyed all ten crystals, the two caged ones through cages it opened. The fifth died to the dragon after that. The sixth was still at full health when its 20 turns ran out: the leave-breath reflex had stopped the fight in 15 of them, and each turn started it over (fixed: the fight steps out of the breath itself and walks round the clouds). The seventh fought whole turns at a time and took the dragon from 200 to 82 health in 17 turns, then walked onto the fountain while the dragon was landing and lost 19 health in 4 s (fixed: it reads the dragon's phase from the game and goes in only while it sits). After respawning it fell 50 blocks off a cliff hopping at the edge (fixed: no parkour jumps over deep gaps). The eighth lost 9 turns walking to its shooting spot through a fireball's cloud, being pulled out by the reflex and walking back in (fixed: walks go round clouds and the crystal shooting steps out of them itself). With the dragon's phase logged, most of each perch turned out to be its flame, 10 s at a time, which the bot waited out far off (fixed: it hits the head from under the neck, outside the flame). It died fighting an enderman inside a cloud: the leave-breath reflex never fired because the fight's jumps kept it off the ground (fixed). **The ninth killed the dragon** in 11 turns (7 minutes), with no deaths: four turns of crystals (all ten), then three perches. From under the neck it landed 30 swings in one perch (the dragon went from 144 to 53 health) and finished it on the next. The flame clouds were within 1° of where its yaw put the head. **The tenth, on today's code, killed it too**, in 8 turns (5 minutes 46 s), with no deaths and its health never under 12: four turns of crystals, all ten of them (one turn was cut short by the dragon's breath, which took it from 20 to 12 health before the reflex had it out), then three turns at the fountain that took the dragon from 200 to 137, 63 and 1, and one more with four shots. The next, on later code, took the dragon to 106 and was killed by an enderman in its last turn. Then, with hits held to a player's reach (from the empty portal under the perch, as `fightDragon` says), 1 of 3. Two angry endermen killed one in its second turn, at 20 health in full iron armour (fixed: the enderman water reflex). One stood on its own cobblestone in the pit, 3.6 blocks from the dragon sat low on its pillar, and when the dragon turned to scan, its head took the bot from 20 health to dead in 4 s (fixed: right under its middle only, unless the way it faces is fixed; see `fightDragon`). **The third killed the dragon**, in 25 turns (13 LLM calls, 15½ minutes), with no deaths: it was hit standing on an earlier run's cobblestone in the pit (the bench now clears it), and once left its water on the ground after eating in it, and had none for the endermen after (fixed: see the enderman water reflex). Then, standing only right under its middle (see `fightDragon`), 1 of 2. One died in its sixth turn, with all ten crystals down: a wing hit it as it climbed out of the pit while the dragon took off, its water against two endermen, poured on a slope, carried it off the cell, and they took it from 15 health to dead in 30 s (fixed: it stays in the pit while the dragon takes off, and pours where the water stays round it; see `fightDragon` and the enderman water reflex). **The other killed the dragon**, in 15 turns (9 LLM calls, 10½ minutes), with no deaths, all 77 of its swings on the body from the pit (the dragon went 200, 136, 102, 61, 35, 10, dead). Its health went as low as 3.3. Waiting 4 blocks out in the pit as the dragon came down, it was hit by the head 4 times when the dragon sat down low (20 to 9; fixed: see `fightDragon`); later, walking in as the dragon sat low again, it stood in the edge of the flame and the eat reflex stopped the fight to eat there (12.7 to 3.3; fixed: see the eat reflex). With the takeoff and water fixes in (not yet the other two), **the next killed it too**, in 17 turns (10 LLM calls, 10 minutes), with no deaths and its health never under 14: three pours of water against endermen (the longest 68 s, no health lost in it), the crystals in four turns, then the dragon from 200 to 149 in its first perch (41 swings on the body from beside the pillar), 136, 75, 10 and dead. In its takeoffs it stayed in the pit, and no wing hit it. What hurt it most were 3 of the dragon's fireballs, 4 health each, standing to shoot (fixed: the sidestep; see `fightDragon`). **The one after, on the same code, killed it as well**, in 16 turns (11 LLM calls, 11 minutes), with no deaths: all 60 of its swings on the body, the dragon from 200 to 187 and 167 with arrows and a perch, then 128, 76, 23 and dead. Its health went as low as 5.8, when it left its water against two endermen after 1 s and both came back, with a fireball's cloud on it too (fixed: see the enderman water reflex). The dragon hit it twice more walking in over the rim as it came down to sit low (fixed: see `fightDragon`), and twice walking into the pit past the front of the dragon sat low and breathing (not fixed). With the sidestep and the plan for the low seat in, **the next killed it too**, in 13 turns (9 LLM calls, 9½ minutes), with no deaths and its health never under 13: the crystals in its first five turns, then the dragon from 200 to 178, 139, 77, 24 and dead, all 66 of its swings on the body from the pit. It stepped out of the way of all 4 fireballs fired at it in the fight, and none hit it; the dragon sat low once, and its head never touched the bot waiting beside the pillar. It was hit twice by the dragon's head when the fight reflex ran after an enderman out of the pit as the dragon came down (18 to 15; fixed: see the fight reflex). With the fix for eating in the breath in as well, **the one after killed it too**, in 17 turns (9 LLM calls, 9¼ minutes), with no deaths, the dragon from 200 to 187, 8 and dead (21 swings on its body to finish it), stepping out of the way of both fireballs fired at it in the fight. But its health went as low as 0.6, in the crystal turns: two endermen came on it and it poured its water, a fireball's cloud came down on it there (14 to 11), it got only a block out of the cloud in 2 s, and then the enderman nook reflex stopped it to dig in, still in the cloud (6 to 0.6; fixed: see the enderman nook reflex). Later up to 8 angry endermen were about it at once, and its water held them off at full health. With the sidestep in the crystal turns and the fight reflex's wait for a teleported enderman in, **the next killed it too**, in 15 turns (10 LLM calls, 11 minutes), with no deaths: the crystals in its first four turns, stepping out of the way of all 3 fireballs fired at it as it shot them, none hitting it, then the dragon from 200 to 107, 95, 72, 18 and dead (68 swings, 7 of them on its head, and 19 arrows). In the fight it stepped out of the way of 4 fireballs; one hit it all the same (19.3 to 15.3), when it walked back toward its aim over the spot where the cloud came down (fixed: see `fightDragon`). Its health went as low as 11.2: the fight reflex, at full health, held its ground for an enderman that had teleported, as it now does, and the enderman came back and hit it four times before the water went down at 13 health. **The one after, on the same code, killed it as well**, in 14 turns (9 LLM calls, 9 minutes), with no deaths: the crystals in its first three turns, then the dragon from 200 to 140, 77, 68, 15 and dead (64 swings, all on its body, and 26 arrows). It stepped out of the way of all 4 fireballs fired at it as it shot crystals, but walked back to its spot 2 s after the last and its cloud took it from 20 to 16 (fixed: see `destroyCrystals`). Its health went as low as 7.5: endermen came on it three times in a row as the dragon flew, and the fight reflex killed two of them; it stepped out of a fireball's cloud at 17.5 to 13.5, and with that cloud 2 blocks off the next fireball's sidestep found nowhere to go, and the cloud took it from 15.5 to 7.5 (fixed: see `fightDragon`). With that fix in, and the leave-breath reflex stopping a nook under way, **both of the next two killed it**, with no deaths. One took 12 turns (10 LLM calls, 9½ minutes): nine crystals in its first three turns, then the dragon from 200 to 81, 78, 15, 13 and dead. Its health went as low as 8.8: the dragon flew into it as it shot crystals (19 to 13 in a second), and two fireballs hit it. The other took 16 turns (12 LLM calls, 11 minutes): the crystals in five turns, then the dragon from 200 to 160, 78, 69, 17 and dead. In one crystal turn it hit none, the dragon flying into it four times, and the plan then fought the dragon for the turn's last seconds and gave only that result (fixed: it gives both). Its health went as low as 8.3: an enderman's hit lifted it a block just as its water went down, the enderman water reflex took that for being carried out of the water and picked it up, and two endermen took it from 19 to 8 before the fight reflex killed both (fixed: see the enderman water reflex). |
| Eyes of ender to the dragon in one run, with a fresh End (its dragon and crystals as the game makes them), from near the world's middle with the kit of a player who has 16 pearls and 8 blaze rods, up to 200 turns | 9 of 13 | **The first killed the dragon**, in 45 turns (32 LLM calls, 28 minutes), with no deaths and its health never under 13: it made its eyes, found the stronghold in 15 minutes, filled the portal and went through, was off the arrival platform 3 s into its first turn in the End, broke the crystals in four turns (opening one cage), poured its water against two endermen twice, and took the dragon to 88, 83 and 17 health in three turns at the fountain and killed it in the fourth. The other got as far, broke 7 crystals in four turns and opened one cage, then died 4 minutes into the End up its tower by the second cage: its dig back down stopped after one block, the walk on found no way down with the dragon close, and a fireball's cloud there took it from 18.3 health to dead in 4 s (fixed: see the cage-tower check under Testing). After its death it made its things again and went back into the End with no water bucket; two endermen took it from 20 health to 1 in 5 s on the island and the dragon's breath killed it there, a minute into the End (fixed: the water bucket and the bow are made again before going back; unit test; not yet in a live run); it was stopped by hand 13 minutes later, making a pickaxe again. The third, on the code with the cage-tower fix, made 12 eyes in its first 14 s (2 LLM calls) and followed their throws down through caves at y 7 to 19, and 19 minutes in it drowned in a flooded cave on the line with 10 eyes, its gear and the stronghold not yet found (fixed: see the cave-line check under Testing); it was stopped by hand 6 minutes later. The fourth and fifth ran on the code with the cave-line fix. **The fourth killed the dragon**, in 44 turns (32 LLM calls, 27 minutes) with no deaths: it made its eyes in its first 17 s (2 LLM calls), found the stronghold 17 minutes in, filled the portal and went through, broke the crystals in five turns (opening one cage), and took the dragon to 140, 135 and 47 health in three turns at the fountain and killed it in the fourth, 9 minutes into the End. Its health fell to 5 once, when a fireball's cloud came down on its tower top by the cage and it took three hits of 4 as it dug down (fixed: see the cage-tower check under Testing). The fifth found the stronghold 15 minutes in, broke 7 crystals in five turns and opened one cage, then died 8 minutes into the End on top of its tower by the second cage, which the dragon had chewed: the dig down over the gap was refused, it fought from up there, and the dragon's breath killed it there (fixed: see the cage-tower check under Testing). It was stopped by hand after 27 minutes, back in the Overworld without its gear. The sixth and seventh ran side by side on the code with the fixes after those (the wall-hit and penned-walker checks the newest), **and both killed the dragon**, with no deaths. Each made its 12 eyes in its first 2 turns, lost its first throw in the sea it started in (the eye sank 11 blocks to the bottom and was not picked up; fixed after: see the eye-pickup check under Testing), found the stronghold under the lake 19 minutes in after 18 LLM calls, and went through its portal, which an earlier run on the same world had left open (it placed no eyes). The sixth, in 48 turns (32 LLM calls, 31 minutes), broke 7 crystals in five turns with none left in sight after them, dug into a nook from endermen twice and poured its water against them three times, took the dragon to 127 and 52 health in two turns at the fountain and killed it in a third, 11 minutes into the End; its health was never under 9. The seventh, in 53 turns (34 LLM calls, 32 minutes), broke 7 crystals in six turns and opened both cages, poured its water against endermen six times, and took the dragon to 188 and 124 health in two turns at the fountain and killed it in a third, 11 minutes into the End. Its health fell to 4 once: with the dragon perched 5 blocks off and hitting it (20 to 12 in 2 s), the enderman-nook reflex stopped it to dig in from an enderman 13 blocks off, and two more of the dragon's hits and its breath took it to 3.8 before it got out (fixed: see the enderman nook reflex). The server gave both bots the "Free the End" advancement. The eighth and ninth ran side by side on the code with the eye-pickup and enderman-nook fixes, each made its 12 eyes in its first 2 turns, and each went through the portal an earlier run had left open (it placed no eyes). **The eighth killed the dragon**, in 40 turns (29 LLM calls, 27 minutes), with no deaths: its first eye sank 11 blocks in the sea it started in and it waited over it and picked it up as it came up, it found the stronghold 14 minutes in after 15 LLM calls, broke 5 crystals in three turns (opening one cage), poured its water against endermen 8 times, and took the dragon to 90 and 61 health in two turns at the fountain and killed it in a third, 12 minutes into the End; its health was never under 9.4. The enderman-nook reflex ran once, from an enderman 14 blocks off, just after the dragon, flying low 22 blocks from the fountain, had hit the bot twice; the water reflex took over a second later. The server gave it the "Free the End" advancement. The ninth's first eye went from where it lay in the sea without coming into its bag, with two dolphins 10 to 14 blocks off (a dolphin takes an item lying in water), and the throw said it was picked up (fixed: see the eye-pickup check under Testing); two more throws' eyes were left lying. It found the stronghold 27 minutes in after 28 LLM calls, broke 7 crystals in four turns, then died 6 minutes into the End: under the dragon sitting on the fountain, in its fight, at full health, three angry endermen came on it, the water reflex walked it to a spot 5.7 blocks from the fountain's middle and poured its water there, and the dragon's head hit it 6 times in 3 s, from 20 health to dead (fixed: see the perch-water and perch-head checks under Testing). It was stopped by hand after 35 minutes, back in the Overworld without its gear. The tenth and eleventh ran side by side on the code with those fixes and the dolphin one, each made its 12 eyes in its first 2 LLM calls, and each went through the portal an earlier run had left open (it placed no eyes). **Both killed the dragon**, with no deaths. The tenth, in 49 turns (36 LLM calls, 31 minutes), began its throws in the sea (one eye broke), found the stronghold 21 minutes in after 21 LLM calls, broke the crystals in seven turns and opened both cages, poured its water against endermen 3 times, and took the dragon to 126 and 68 health in two turns at the fountain; it died in the fourth turn after those, 9 minutes into the End, the three between cut short by reflexes (two enderman fights and the dragon's breath). Its health fell to 5.9 once: 16 blocks out as the dragon sat down on the fountain and turned to face it, it walked in for the pit under its middle and through its head, three hits in 2 s through iron (18.4 to 9.1; the walk stopped only at the breath's edge), and the eat reflex stopped the fight; a fourth hit took it to 5.9 before the dragon head reflex, in its first live run, took it out to 16 blocks from the middle (fixed: walks keep off the head both ways it may point, and a walk in that gets the bot hit stops; unit test; see the perch-approach checks under Testing, which with the game's own exit portal did not reproduce the hits; live in the twelfth and thirteenth, below). The eleventh, in 49 turns (31 LLM calls, 29 minutes), found the stronghold 16 minutes in after 14 LLM calls, broke the crystals in ten turns and opened both cages, dug into a nook from an enderman once and killed 4 with its sword, poured no water, and took the dragon to 183, 69 and 30 health in three turns at the fountain and killed it in a fourth, 11 minutes into the End; its health was never under 11. The server gave both bots the "Free the End" advancement. The twelfth and thirteenth ran side by side on the code with the perch walk-in fix (and the Nether walk-height one), each made its 12 eyes in its first 2 LLM calls, and each went through the portal an earlier run had left open (it placed no eyes). **Both killed the dragon**, with no deaths, the quickest of these runs. The twelfth, in 31 turns (29 LLM calls, 21 minutes), found the stronghold 12 minutes in after 14 LLM calls, broke the crystals in five turns (9 of them, opening one cage), poured no water, and took the dragon to 130, 99 and 56 health in three turns at the fountain and killed it in a fourth, 8 minutes into the End; its health was never under 11, from four of the dragon's hits as it flew past the bot's tower by the cage. The thirteenth, in 34 turns (33 LLM calls, 24 minutes), found the stronghold 14 minutes in after 16 LLM calls, broke the crystals in seven turns (9 of them, opening both cages), poured no water, and took the dragon to 142, 136, 78 and 19 health in four turns at the fountain and killed it in a fifth, 9 minutes into the End; its health was never under 15. In their fountain turns the perch walk-in fix ran live for the first time: the bots walked in toward the pit under the dragon's middle 8 and 16 steps, all but one while it was still coming down to land, and the dragon did not hit either bot at the fountain. The server gave both bots the "Free the End" advancement. |
| Shooting check (pillars 16 to 24 blocks out, one 30 high) | 4/4 | |
| Bow and 32 arrows | 0 of 4; then 2 of the next 3 | It had 7 of the 8 flint after three turns, then stood in water where there was no spot to set gravel down, for the rest of its 30 turns (fixed: it walks to dry ground first). The second made the bow (string from spiders) and 2 arrows, and found no chickens for feathers within its 30 turns. The next two set the stage aside after 15 and 13 turns, both with no deaths: one had the bow and 20 arrows and was 3 feathers short, with no chickens found; the other was in snowy hills with its flint but not a chicken about (fixed: in snow country with no chickens it digs snow for snowballs, which count instead of arrows). Of the next three, two reached it with snowballs in snowy mountains; the third set it aside after 10 turns with no chickens found, the flint alone taking 5 turns (86 gravel dug for 8 flint). In recording 25 the bow stage started 60 blocks down, by the lava where the bot had built its portal: 3 turns setting gravel down where the server would not take it (fixed: a spot the server refused is not tried again), two minutes running from zombies and skeletons in the dark, then a creeper killed it (fixed: it climbs to the surface before starting on the bow). Of three more at random spots, one in 14 turns (12 chickens killed for 8 feathers); one set it aside after 6 turns with its flint and no chicken found, which in a full run means on into the Nether and back to the bow when chickens are in sight; and one was dropped by the server after 29 turns: a chicken it had given up on (missed twice) stood in sight, the feather search's walk back to chickens seen answered "in sight already" at once, and the loop went round 1.5 million times in 20 s with nothing else running (fixed: it looks further unless a chicken it can hunt is in sight, and waits 50 ms each time round). After the fix, 2 of 3: snowballs in 1 turn, and the bow and arrows in 9; the third set it aside after 6 turns, no chickens within its two looks round |
| A bed (wool from sheep), from a stone pickaxe and 4 logs | 1 of 3 | Twice the bot had 3 brown wool and crafting said a brown dye was missing: a coloured bed also has a dyeing recipe (a bed and a dye) that fits the 2x2 grid, which hid the wool one, and the ingredient check ranked the dye recipe closest (fixed: the table is chosen from the recipes there are ingredients for, and planks and sticks the logs in hand make count as nearly there). Then a bed in 3 turns |
| Sleeping at night | 2/2 | Slept the night away in turn 1 each time, once in a bed standing nearby and once in its own, which it picked up again in the morning. The first try never went to bed: a parallel test set the world's clock to morning (one clock for the whole server; and the night only passes when every player on it sleeps, so this runs on its own) |
| Reflex scenarios | 23/23 four times, then 24/24 twice with the standing-in-fire scenario; 23/24 once (hide-from-skeleton: the skeleton never shot; it passed twice on its own right after); 26/26 with the flooded cave (air only in a pocket 12 blocks off) and walling in on a bridge from three blazes; the seven water scenarios, the new steep pool (walls three blocks high) among them, 7/7 after the bot learnt to dig steps out of it; walling in and the pillar 2/2 after the wall facing the blazes went first; 26/27 in the next full run (hide-from-skeleton again), then on its own a pass and a fail: the skeleton missed every shot, so the bot, never hit, did not count it as shooting and stood in the open at 4 health (fixed: an arrow or fireball aimed at the bot counts, hit or miss, and an archer 6 blocks off no longer stops it digging in); after that hide-from-skeleton 3/3 and the zombie, creeper, flee, unarmed-skeleton, pillar and bridge scenarios 7/7. The new wither-pair scenario (two wither skeletons on a bot at 11 health, in iron armour with a sword and shield) passed 3/3: it built three blocks up within 2 s and killed both from there in about 7 s, still at 11 health. Run on the old reflexes, it fought, ran, and built up only at 1 health, twice. A swarm of six small magma cubes made the bot run until tiny cubes (their size is left out of the metadata at the default) were counted as a tenth of a mob, a small one a quarter; then it killed them all at full health. Holding ground with the shield raised against one wither skeleton lost 5 health in 3 of 3 tries, where the usual fight lost none in 2 of 2, so the shield-up fight is kept for two or more; with that, one wither skeleton cost no health in 3 of 3. With the two pressed right up against the bot (wither-pair-close), the pillar went up in only 1 of 3 tries, and that one cost 5 health: the bot hit the mob in the way before jumping, and it was back in the column by the top of the jump (a mob just hit ignores the next hit for half a second). Hitting at the top of the jump and placing the tick after, it passed 4 of 4, losing no health while building. The new wither-by-spawner scenario (one wither skeleton coming along a fortress bridge at a bot beside a spawner, bow in hand) passed 2 of 2 with no health lost, and zombie-fight, wither-one and wither-pair-close still passed. With lava at the body's edge counted, the gravel column stepped out of sideways, no reflexes in bed and eating to full while withering, the whole suite passed 37 of 37; then the two buried scenarios, three wither-pair ones and lava-escape passed 6 of 6, twice. The new warden-flee scenario (a warden 8 blocks from a bot in full iron with a sword; without its AI, so it tests the decision) passed 2 of 2: the bot ran 17 blocks, to 24 from the warden and out of its sensing range, without a swing, and marked 48 blocks round it to keep off. In the next full run (42 scenarios), 40 passed: the bot burned to death on magma-floor, and idle-under-water failed after it (respawned in water, it had used up its three tries to get out). The magma scenario then failed 1 time in 3, 5 and 6 on its own: each burn lifts the bot off the block for a tick, and the hot-floor reflex took that as having stepped off and started its count over, so it never moved (fixed: off the magma for 1.5 s before the count starts over). With that, the magma, fire and under-water scenarios passed 32 of 32 (eight runs). The new wither-one-low scenario (one wither skeleton on a bot at 8 health) and the other wither and pillar ones passed 16 of 16 over two runs: at 8 health the bot built up within 5 s of the skeleton coming and killed it from the top, losing 2.5 health once and none the other time. The two new enderman scenarios set an angry enderman on a bot in iron with a sword: 10 blocks off at health 11 (enderman-low), and 1.5 blocks off at health 8 (enderman-close). Both passed 3 of 3: the bot dug the nook and killed the enderman from it in 9 hits, losing no health once in it. At 8 health, enderman-close is often hit while digging in: over the 9 runs logged, twice in 4 (down to 0.35 health), once in 2 (down to 4.2), and not at all in 3. The knockback of the hit that angers it puts it 4 blocks off, so the bot digs (about 2 s) rather than pillars. The first hit lands while it digs the shaft's first block (its head still above ground), the second as it steps from the pit into the tunnel: the enderman, hanging over the hole, drops in beside it. Digging the whole tunnel from the pit and then stepping in at one go made no clear difference (0.35 and 8 health left in two runs), so it was left as it was. A first version passed while the bot died: deaths only counted from 1.5 s after the bot spawned, and the enderman was out of sight after the respawn (fixed: the scenario watches for the death itself). In the same runs zombie-fight and wither-one-low passed; wither-pair-in-hole failed once, when the setup buried the bot, then passed 3 of 3. The new enderman-wall scenario (a floor one block thick over a cave, a hill to the west) passed 6 of 6, the bot ending two blocks into the hill with no health lost; enderman-low passed 9 of 9 more. In one full run (11 scenarios), enderman-low and enderman-close both failed with nothing happening: the enderman was summoned and hit, and for 70 s it never came and no reflex fired. That did not happen again: wither-one-low then the two enderman scenarios passed 2 of 2, and the same 11 in the same order passed 11 of 11 on the other test server. The scenario now reports what the bot saw of the enderman when that happens. The new junk-in-tunnel scenario (above, under the drop-junk reflex) passed 3 of 3 with the look fix. The new enderman-pressed scenario (an angry enderman pressed against a bot at 6 health in full iron) is the hardest yet: building up, the bot is hit once or twice on the way, and in 8 of 10 runs on the final three-high pillar code it lived (ending at 1.6 to 3.8 health). Then the pillar blocks were placed with the look snapped onto the spot (see hide): refusals with nothing in the way went from 56 in 88 pillars to 0 in 24. The scenario runner had two flaws, both fixed. It counted a death only up to the check, so a bot left at 2.5 health beside two wither skeletons passed wither-pair-fight, died a second later, and failed the next scenario instead; now a death up to 3 s after the check, or while the bot is still withering, counts against the scenario it happened in. And reflex cooldowns carried over from one scenario to the next: after one death, the next two scenarios failed with the reflex each needed (hide, the nook) still waiting out its 20 or 30 s. Now they are cleared between scenarios, and at a death in play too. With the water fixes, the 16 hide, wither and enderman scenarios and the 6 water ones passed 38 of 44 over the two test servers. The 6 water ones passed 12 of 12. Of the 6 failures, 3 followed from one death through those flaws; the other 3 were deaths: enderman-close, wither-pair-in-hole (it withered away at the top), and enderman-pressed, where the hit knocked the enderman 4.2 blocks off and the bot, at 6 health, started on a nook and died a second later (fixed: see enderman nook). The 16 then passed 60 of 64, run twice on each server. enderman-pressed died twice, getting to the top of a three-high pillar at 2 health. wither-pair-close and wither-pair-fight each failed once on time: from a pillar raised to four, only a skeleton right beside it is in reach, and the pair was not killed within 60 s, though the bot lived. With the pillar five high against endermen, the four enderman scenarios passed 23 of 24, with enderman-pressed 6 of 6. The one death was in enderman-low: an enderman got into the nook, and the bot did not fight it (fixed: see enderman nook). Then the 16 passed 32 of 32 and the four enderman scenarios 16 of 16, on two servers. The new horde scenario pens the bot in with ten mobs round it at 4.5 blocks (eight zombies, a spider, a skeleton; a stone sword, a shield, an iron chestplate and 64 cobblestone, at night), so that running fails as it did in recording 27. Building up only once running had failed, it died 1 time in 1: five zombies stood in the bot's cell and the server refused the first block three times. Building up while they were still closing in, it passed 9 of 9: on top at 17.5 to 20 health, and 30 s later at 10.6 to 19.4, having killed the spider (in 8 of the 9) and at least 3 of the zombies from there; the zombies' jumps at the three-high pillar did most of the damage, until the raise-pillar reflex put a fourth block under it. The new skeleton-unarmed-close scenario (an unarmed bot, a skeleton 5 blocks off that does not shoot) failed once on a check that a zone left by the scenario before had taken the mark; with the check fixed it passed 3 of 3, the bot 11 blocks off and the place marked; skeleton-unarmed passed 3 of 3, and the other hide, flee, fight, pillar, magma, wither and bridge scenarios 11 of 11. The new lake-overhang scenario rebuilds recording 28's drowning: the bottom of a lake under a rock roof that leaves the water 2 deep, the open surface 5 blocks across and 3 up past a ledge, an action holding the bot there. On the old reflexes it failed 3 of 3: they waited for 6 air, pushed at the roof, found no air, and the bot came out at 7 and 9 health, or drowned. With the swim route the alarm went at 13 air, 9 blocks of swimming from the surface, and the bot came up at full health with 8 air left, 7 times in 7. In one of the first 3 it then hopped on over the far side of the one-block bank and fell 16 blocks (the fix is in recording 28's row below); with that fix it got onto the bank 4 of 4. With a drowned at it and no weapon (lake-overhang-drowned) it passed 4 of 4: three times it came up in the middle of the fight and reached the bank at 17 or 18 health with 6 air left; once it killed the drowned first, bare-handed (10 health lost), then swam out. The perched scenario (leaves 6 blocks over the ground and nothing under them, a walk to a spot 10 blocks off) passed 2 of 2: no way after 57 places looked at, then the walk with drops, 3 damage. The other water scenarios passed 6 of 6 with the swim route, and the lava, fire, magma and pool scenarios, which use the same push, 6 of 6 (lava-lip ended at 4 health, 5 to 6 in earlier runs and 5 in 4 of 4 repeats after; lava-escape at 9, then 7 and 9 in repeats; the drowning-waterlogged bot, which lost 9 health in earlier testing, lost none). The new blaze-out-of-reach scenario (a blaze hovering 6 up and 8 off a nether-brick floor, shooting at a bot with a sword, a bow and arrows) passed 1 of 1: the blaze was dead in 8.7 s, from 3 arrows. In the same run wither-and-blaze, enderman-low, enderman-wall and enderman-pressed passed, and enderman-close failed: the bot dug a nook 4 blocks from the enderman at 8 health and was hit down to 0.35 (fixed: at 8 health or less it goes up out of reach of an enderman within 6 blocks). After that fix enderman-close passed (a pillar five high, 8 health to 4), and so did enderman-low, enderman-wall, creeper-flee and low-health-flee; enderman-pressed failed, hit from 6 health to 4 before the reflex fired, and died two blocks up its pillar. The two fall scenarios passed 2 of 2: with a water bucket the bot poured it and took no damage. The full suite then passed 57 of 61 on the code of that time: death-record failed on a new check of the harness's own (fixed), enderman-close died 2 blocks up its pillar (the enderman 1.5 blocks off hits 8 health to 4 before any reflex can act, and again before the pillar is high enough), wither-pair-in-hole withered to death from 4 health on its pillar, and wither-by-spawner failed after that death. The new enderman-cap scenario (a fungus cap one block thick, another 3 blocks over, an angry enderman 5 blocks off at 12 health: no nook, hole or pillar) walled in 2 times in 7 at first: both cells of one side stayed open, where the enderman came at it. With the block placed once the mob is knocked out of the cell, 5 of 5, and 2 of 2 since. blaze-out-of-reach failed 4 times in 10 (twice the blaze hovered 3 to 4.5 blocks off, neither shot nor hit; once one knocked back by an arrow went on shooting from past 16 blocks; once the blaze never turned on the bot); with the bow drawn past 3 blocks, out to 24 and at a blaze in sight up to 16, 5 of 5, each dead in 5.3 to 5.6 s from 4 arrows. enderman-wall failed once (a dirt hill: the enderman took a roof block of the nook and got in); with dirt over the tunnel swapped for netherrack, it passed 2 of 2, and death-record, enderman-low, enderman-close, enderman-cap, enderman-pressed, wither-and-blaze and wall-in-on-bridge 2 of 2 each. The full suite then passed 60 of 61. The one failure was enderman-wall: the swap dug a dirt roof block out with the enderman close, it stepped into that column before the netherrack could go in (the server refused the block with the enderman in the cell), and with the roof open it got into the nook and killed the bot (fixed: no swap with an enderman within 8 blocks of the roof or an angry one within 16, and a refused block is tried again and then replaced with any block). Since then the water and fight scenarios passed 14 of 14, the new open-sea among them (deep water walled 3 blocks over its surface, 60 s idle: lowest air 17, no health lost). enderman-close passed 5 of 5, each time hiding up a pillar first (once the flee had started before the hide, from a hit that knocked the bot off the ground; fixed); it ended at 0.35 health twice, as the pillar takes about 3 s against a hit a second. enderman-wall passed 13 of 14 (the failure: the enderman took the dirt roof over the tunnel and got in), enderman-pressed 5 of 5. The new hole-waits-out-archer (4 health, no food, a skeleton by the hole, by day) passed 2 of 2: in the hole for 100 s, out within 20 s of the kill (since the 20 s wait for an archer to be gone, out 23 s after the kill, 2 of 2). The new enderman-roof-taken (the roof block over the tunnel taken away as the enderman comes) failed 3 of 3 at first, one a death. With the roof put back from the fight and by a new mend-nook reflex, in a block endermen cannot take, it passed 1 of 7 (one death: with the enderman already in the gap the block would not go in). With a step one block further into the rock when an enderman gets in beside the bot, 3 of 7 (three deaths; in two the bot tried to mend the roof first, with the enderman in the gap); with that step taken first, and at once when one stands at a gap, 4 of 4, each killing the enderman for one hit taken (11 health to 7). The new sea-cliff scenario, the real spot where a stage bot drowned (seed 12345, under a stone overhang at the foot of a sea cliff), passed 2 of 2, out on the bank 7 blocks off within 11 s, and 2 of 2 at night with explores going on through it. A run of nine scenarios after that passed 7: enderman-wall stepped one block further into the rock and killed the enderman for no health lost, which the test did not yet count as in the nook (fixed in the test), and enderman-pressed died, the first block of its pillar refused with the enderman standing in that cell (fixed: a step into the free cell furthest from the mob, then the pillar from there). Then enderman-pressed passed 4 of 4, enderman-close 2 of 2 (once at 0.35 health again) and enderman-wall 2 of 2; no enderman stood in the pillar's cell in those runs, so the new step was not yet tried. A new enderman-pinned scenario holds the enderman for 3 s where its body takes a fifth of the bot's own cell. It passed 3 of 4: the step fired in two of them; in the death, the second block was refused, the enderman's body in the column above the first cell, which the check before stepping did not look at. With the whole column checked, for any mob 2.5 blocks tall or more, before the first block goes in, enderman-pinned passed 6 of 6 and enderman-pressed 3 of 3, the step to a free cell taken in all six pinned runs and two of the pressed ones; wither-pair, wither-pair-close and enderman-close passed in the same run (enderman-close at 0.x health again). The new steep-pool-low-air scenario (the steep pool, with the bot's air run down to 9 before it starts) passed 4 of 4, then 1 of 1, out by dug steps each time with its air never under 8. It does not quite rebuild recording 37's drowning, as the air was full again before each dig (since then the dig stops for air when the head is under water with 9 air or less, and gives up after three tries). The new wall-in-by-fence scenario (three blazes, and fortress fences in three of the cells the walls go in) failed 5 of 5 at first: 8 to 12 s after walling in, the dig-out reflex took the walls down, with the three blazes hovering 20.1 to 23.5 blocks off (in the two runs that logged it), just past the 20 it looked within; in the other three runs the new mend-box reflex cut dig-out short. With dig-out waiting while any blaze or ghast is within 32 blocks, seen or not, and mend-box leaving the walls alone while dig-out or a window fight has them open, it passed 3 of 3. The new wall-in-on-soul-sand scenario (a soul sand floor and three blazes) passed 2 of 2, then 1 of 1, walled in a block up from the floor with no cell open. In the same runs flee-boxed-in, steep-pool, wither-and-blaze and wall-in-on-bridge passed. With the window and fire fixes, wither-and-blaze, blaze-out-of-reach, wall-in-on-bridge, wall-in-by-fence and wall-in-on-soul-sand passed together, and the new wall-in-fire-gap scenario (three blazes, and fire set in a wall cell once the bot has walled in) passed 3 of 3: the mend-box reflex put netherrack in the burning cell within about a second each time, with no health lost. The new blaze-pair-close scenario (two blazes, one 2 blocks off, at a bot at 13 health with sword, shield, bow and arrows) passed 3 of 3 with the fight keeping the sword in hand and standing against a close pair: both blazes killed each time, the first within 6.9 to 8.4 s, no flee, health never under 13 (it was not run on the code before). In the same round wither-and-blaze, blaze-out-of-reach, wall-in-on-bridge and wall-in-fire-gap passed. The new waterfall-step scenario (recording 38's drowning spot as near as its frames show it: a stream one block wide falling 3 blocks, the bot at the foot of the fall with its air run down to 9, a dry ledge a block up beside it) passed 3 of 3: leave-water had it breathing again with its air never under 7, on the ledge twice and standing in the shallow stream once. With shots held when a block would stop the arrow, blaze-out-of-reach, blaze-pair-close and wither-and-blaze passed 2 of 2 each; with the fight with a close blaze also kept up to 5 blocks, blaze-out-of-reach, blaze-pair-close, wall-in-on-bridge and wall-in-fire-gap passed 2 of 2 each. The new lava-pocket scenario (a bot in a pocket one block wide and two high in stone, a lava pool two blocks off, the block between them taken out) passed 3 of 3: the block-lava reflex put cobblestone in the gap and the bot lost no health. On the code before it failed 2 of 2: the pocket filled with lava and the bot had to get out of it. lava-escape, lava-lip, standing-in-fire and magma-floor passed in the same run. The new wall-in-hungry scenario (walled in by three blazes, with a fourth held still against the wall, then made hungry and hurt to 8 health) passed 3 of 3: it ate walled in and was at 16 health 10 s later. With one sight check for the shot and the spot to shoot from (see the blaze row), blaze-out-of-reach, blaze-pair-close, wither-and-blaze, wall-in-on-bridge, wall-in-fire-gap and wall-in-hungry passed 2 of 2 each. After recording 45's fixes the whole suite passed 87 of 88: in wither-pair-in-hole a jump-hit sent the pillar a block higher, too high for the bot to finish the pair off from within the test's 60 s; it passed 2 of 3 more runs: it fails whenever such a hit lands. The new `rod-outside-walls` scenario (walled in by three blazes on a nether brick floor, no bow, a blaze rod dropped 3 blocks off) passed 2 of 2: the bot went out for the rod and was back in its walls at full health in 15 s. The new `fight-stuck-shot` scenario (a zombie that can't be hurt up on a post two high, a skeleton summoned behind the bot 2.5 s in) passed 3 of 3 once the fight counted only the target's own hits on the bot: it left the zombie after 9 s and killed the skeleton; on the code before it passed 1 of 2 (20 s at the zombie in the other). With those changes zombie-fight, three-zombies-sword, skeleton-unarmed, fight-no-progress, magma-swarm, wither-pair, wither-one, wither-and-blaze, blaze-out-of-reach, blaze-pair-close, piglin-pair and wall-in-on-bridge passed. The new `leave-walls-by-code` scenario (see mend walls) passed 2 of 2; on the code before it failed 1 of 1, the walk stopped at its first block with "the shelter wall ... lets fire in (air)". The new `tower-blaze` scenario (see hide) passed 6 of 6, and passed 4 of 4 on the code before as well; `slip-away` passed 6 of 6 and `slip-away-hole` 3 of 3 (see `killBlazes`). The new `tower-ghast` scenario passed 2 of 2 and failed 1 of 1 on the code before (no walls); `blaze-in-walls` passed 3 of 3 and failed 2 of 2 on the code before (see kill in the walls), and tower-blaze, rod-outside-walls, leave-walls-by-code, wall-in-on-bridge and slip-away passed with it. With the perch walls and the longer stay in walls by a crowd, pillar-ghast, wither-and-blaze, blaze-out-of-reach, rod-outside-walls, leave-walls-by-code, blaze-pair-close, wall-in-on-bridge, wall-in-by-fence and wall-in-fire-gap passed. The new `mob-in-corner` scenario (see kill in the walls) passed 3 of 3 and failed 1 of 1 on the code before; `mend-stops-code` (see mend walls) passed 3 of 3 and failed 1 of 1 on the code before; `leave-walls-by-travel` (code that walks to a spot past the walls with `travelTo`) passed 3 of 3, and 1 of 1 on the code before, as its dig is seen there; with them leave-walls-by-code, blaze-in-walls, hide-from-skeleton, rod-outside-walls, slip-away, slip-away-hole and tower-blaze passed. | |

Two later benchmarks of the blaze-rods stage, each 3 runs of up to 20 turns in fresh Nether ground
near (-120000, 60000), with a bow, iron armour and a gold helmet: on 9be384f, 1 of 3, with one death,
in lava (fixed: see the lava-return test in the `tunnel` row); on 48621ee, 1 of 3, in 8 turns and
4 LLM calls, with no deaths. Of that one's misses, one found its fortress late, boxed a way out 17
steps from 6 blazes at its spawner and ran out of turns with no rods; the other found no fortress in
its 20 turns.

### Results (stages 3 and 4)

Same server and provider, so again no Claude usage.

| Run | Result |
| --- | --- |
| Skill library: 4 runs to the stone pickaxe, one shared library that starts empty | 4/4. Run 1 defined 3 skills and each was saved after its first call that worked; runs 2 to 4 defined none, found the 3 in their prompts and only called them. After the 4 runs the library recorded, for example, `craftStonePickaxe`: worked 4 of 5 calls (one call ran out of air under water) |
| 2 runs to the iron pickaxe (9 milestones), fresh library | Run 1: 9/9 in 8 minutes, 18 turns, no deaths; 9 skills defined and saved. Run 2 stuck on food: the scripted hunting skill picked an animal 32 to 48 blocks away, which `attack()` (32 blocks) can't see, and failed 42 times in a row. Fixed in the scripted skill (it now walks closer first) |
| Curriculum test, all 22 milestones | First run: 22/22 milestones, 14 of 16 stages right. The two misses were a test race (the first check ran before the teleport to the platform) and `sleepInBed` failing with "there's only half bed" when the server hadn't sent the bed's other half yet; both fixed. Second run: 16/16 stages. The first run killed the dragon (`/kill`) and the exit portal completed the last milestone; in the second, the dragon was already dead, so the open exit portal completed it on arrival |
| Curriculum test, all 25 milestones (after the bed and the gold helmet were added) | Two runs failed on test faults. The first failed 3 stages: the test predated the bed milestone. The second failed 1 stage, which still checked that a chestplate carried stayed in the bag (the bot now puts armour on by itself), and ran out of turns at 24/25: on a server whose dragon was already dead, it looked for the exit portal before the portal had loaded. With the test fixed, the third run passed: 25/25 milestones, all 15 stages |

### Timelapse recordings

Six recordings with the scripted provider, each a new player in a fresh area, set to stop at the
water bucket (11 milestones). Each one ran into something, which was fixed before the next. The last
one is the published video.

| Recording | Result | What it showed, and the fix |
| --- | --- | --- |
| 1 | aborted | The start bordered a mountain: caves and few animals, and the camera lost the bot in trees. Starts are now picked on plains next to a forest (`locate biome`); the camera moves in front of leaves |
| 2 | 8/11, no video | At the iron pickaxe the stand-in had no rule for "no planks to make a crafting table" and repeated itself. Now it fetches logs. Stopping with Ctrl-C lost the video: Playwright's own Ctrl-C handler closes the browser and exits with 130; the recorder now launches Chromium with Playwright's signal handlers off |
| 3 | 6/11 | Chasing chickens took the bot over 32 blocks from its furnace with no cobblestone for another. The error now says what to do; the stand-in makes a new furnace, and moves somewhere else when asked to rethink an error it has no rule for |
| 4 | 9/11, 3 deaths | A falling stalactite, then zombies at the world spawn. The stand-in's pickaxe rule made only a wooden pickaxe, which can't mine iron; it now makes a stone one |
| 5 | 9/11, 3 deaths, no video | Drowned in a lush cave: the air checks only knew water, seagrass and kelp, so a waterlogged block at the eyes hid the water. Waterlogged blocks count now. Also: a wooden pickaxe from 2 oak planks and a dark oak log failed (recipes take one kind of planks), as did one from 2 logs (sticks used the planks); fixed, with `npm run test:crafting`. The job's timeout killed the run before the video was made; SIGTERM now stops like Ctrl-C |
| 6 | 9/11, 1 death | Iron pickaxe in 11 minutes with no deaths, then a 50-block fall, a respawn at the world spawn in an ocean, a stone pickaxe remade in one turn, and no trees within reach for a crafting table. Stopped by hand after 88 turns (29 minutes); 66 seconds of video |

A false alarm found afterwards: for a while the reflexes also counted the air bar going down as
being under water, with no water at the eyes. mineflayer's air reading sometimes fell to 0 on dry
land at full health, so the surface reflex fired 24 times in recording 6 with nothing to swim out
of. The air bar then counted only together with water at the eyes. The cause turned up in the long
recording below: mineflayer 4.39 sets `bot.oxygenLevel` from the air of *any* entity whose data the
server sends, not only the bot's (a mob drowning nearby reads 0; a dolphin swimming nearby read as
"air 286/20" while the bot itself drowned). The bot now keeps its own air from its own entity data
(`trackAir` in `src/bot/water.ts`), and `bot.oxygenLevel` reads that.

Then the long recordings, from nothing to the dragon or 4 hours (6 from recording 73), whichever
comes first. Recordings 21 to 72 each started in country no one had played in, 35,000 blocks or
more from the world's centre (from recording 26, 150,000 or more; lately millions), but strongholds
are only ever within about 24,000 blocks of it: a run that got that far would have had a walk of
thousands to millions of blocks to the nearest one, following eyes of ender. None got
as far as the stronghold, so it never showed. From recording 73 on, each one is a player's first game: a new world
(seed 12345, never played) and a start near its spawn, about 1,300 to 2,800 blocks from the
strongholds of the first ring.

| Recording | Result | What it showed, and the fix |
| --- | --- | --- |
| 7 | 10/23, 2 deaths, stopped by hand after 36 minutes | Torches in 5 minutes, then drowned getting iron (the dolphin air reading above), and respawned at the server's spawn 3,700 blocks away with nothing. From there it remade its tools, got the iron pickaxe, armour and a shield, then spent 30 turns hunting at night on a mountain (random exploring walked it back and forth), aimed at the same unreachable water for the bucket six times, and was shot off a pillar by a skeleton. Fixed: the bot's own air; the start as the spawn point; exploring for new ground; the bucket passes over water it can't reach; the iron step fetches fuel; and the bed milestone, so nights are slept through |
| 8 | 8/24, 0 deaths, stopped by hand after 16 minutes | Wood to torches in 6 minutes. Then the bed: with two white wool and no planks, crafting said a white bed lacked a white dye and a black bed (the recipe that dyes a bed another colour), and the bot spent the last 10 minutes exploring on the "make a bed" step. Fixed: an ingredient of the same kind as the result counts as hard to get, so the error names the planks, and the bed step cuts a log first when it has no wood |
| 9 | 12/24, 0 deaths, stopped by hand after 28 minutes | A bed 7 minutes in, the iron pickaxe at 9, armour and a shield at 15, a water bucket at 19; slept through both nights and carried the bed on. Then the iron pickaxe wore out while mining, and without one the diamonds could not be mined: over 30 tries ended in "needs an iron pickaxe or better". Fixed: tools that are wearing out show in the observation, and a lost iron pickaxe is made again before the diamond pickaxe |
| 10 | 10/24, 2 deaths, stopped by hand after 27 minutes | The iron pickaxe, then a night in a flooded cave: 18 turns of "the server refused to place the bed", which was set down with its head against the cave wall. Fixed: `sleepInBed` looks for a dry two-block spot and stands at its foot end, and the stand-in stops asking for the bed after that error. Both deaths were drownings: the nearest air was a pocket 12 blocks off, past the reach of the swim-up reflex. It now swims to air up to 16 blocks away |
| 11 | 10/24, 0 deaths, stopped by hand after 32 minutes | The iron pickaxe in 10 minutes and a night slept through, then 25 minutes in a cave pool with walls three blocks high on every side. The leave-water reflex ran 30 times back to back while the action waited for its turn. Fixed: it digs steps up out of a pool it can't climb (`steep-pool` scenario), a reflex that runs four times in a row rests for 45 s so the action gets a turn, and three tries in a minute that don't land rest it too |
| 12 | 14/24, 0 deaths, stopped by hand after 32 minutes | The furthest yet: wood to the iron pickaxe in 9 minutes, armour and a shield at 14, a water bucket at 16, the diamond pickaxe at 18 and 10 obsidian cast at 22, with a bed made and a night slept through on the way (another dusk found no room for the bed within 4 blocks: it now walks up to 12). Then, 60 blocks down with raw iron for the flint and steel and nothing to burn, it asked for logs once a second for 9 minutes. Fixed: `climbUp` back to the surface, and smelting burns a spare wooden tool, or the lava bucket once the obsidian is cast |
| 13 | 6/24, 0 deaths, stopped by hand after 12 minutes | The furnace in 2 minutes, on a coast. Then 10 minutes on food: each random explore went out over the sea, the leave-water reflex swam it back to the same shore, and no animal was ever in sight. Fixed: random exploring counts the water along each way and keeps to land, and the hunt looks 64 blocks out instead of 40 |
| 14 | 8/24, 0 deaths, stopped by hand after 21 minutes | Eight milestones in 5½ minutes (the stone pickaxe at 1:31, the furnace at 2:11, food at 5:05, torches at 5:25). Then 16 minutes on the bed with 1 wool, never finding a second sheep, 1,000 blocks out. Fixed: the bed is set aside after 3 turns without more wool (see Curriculum). On the way it left two mutton in a furnace when its one plank burnt out (fixed: fuel enough for the batch, topped up as it burns) and then made a new furnace 40 blocks on (fixed: it walks back to one it left, up to 96 blocks). Not published |
| 15 | 10/24, 0 deaths, stopped by hand after 26 minutes | Wood to the iron pickaxe in 9½ minutes, with a bed made on the way. Then the iron pickaxe wore out with no planks left for sticks: making a new one failed 752 times on "Missing ingredients for 4 stick", and the stand-in's rethink rule (268 times) lost out to its worn-pickaxe rule. Fixed: the stand-in's rules for what is missing (logs, fuel) come before the worn-pickaxe rule, and after a rethink it drops the subgoal it was stuck on and climbs up or explores. Not published |
| 16 | 10/24, 1 death, stopped by hand after 18 minutes | Wood to the iron pickaxe in 10½ minutes, the bed included. Then, out of iron in range at y 42 in a mine, it set off on a random walk underground that led 27 blocks into a flooded cave, and drowned with no air in reach. It lost everything, walked 172 blocks back towards a death spot 570 blocks off under the cave's roof before the pathfinder gave up, and then wandered back into caves with no pickaxe. Fixed: `explore` climbs out of a mine first, and drowning under a cave's rock roof counts as lost, not a place to dive back to. Not published |
| 17 | 10/24, 5 deaths, stopped by hand after 19 minutes | Wood to the iron pickaxe in 7¾ minutes, the fastest yet, and `explore` now climbed out of its mine (y 43 to 64) before setting off. Then, mining in a big cave, it dug out the block it stood on and fell 24 blocks, losing its iron pickaxe and chestplate (fixed: `bot.dig` itself refuses the block under the bot's feet over a drop of more than 3 blocks, or lava, so the collect plugin and the pathfinder are covered too). It respawned 40 blocks from the mouth of that cave, which was full of skeletons, and died there four more times in four minutes: unarmed, going back for its items, then for 6 dirt and 2 cobblestone, then for stone to make a sword (fixed: a flee from three or more mobs, or a second death to mobs within 30 blocks, marks the place for 15 minutes; until the bot has a real weapon and two pieces of armour, the pathfinder pays extra to step there, mining and `explore` go elsewhere, recovery is skipped, and the planner is told; and a death that lost only common blocks no longer sends it back). It also lost its bed when it slept and broke it (fixed: it walks to the dropped bed). Not published |
| 18 | 9/24, 2 deaths, stopped by hand after 43 minutes | Wood to the iron pickaxe in 12 minutes (no sheep seen: the bed was set aside). Then 20 minutes on iron armour: it went back and forth after a cow it could not get to (fixed: hunting walks to animals more than 20 blocks off, skips ones it still can't reach and explores when none can be), wore its iron pickaxes down on plain rock (fixed: with a stone pickaxe on hand and no hostile mob within 10 blocks, both the tool choice and the pathfinder's digging keep the iron one for ore, and the planner makes a spare stone pickaxe from the cobblestone it carries), and spent 90 s trying to leave water (fixed: three tries in two minutes, then a 75 s pause). At night, mining at y 48, it ran from a creeper, two skeletons and a zombie (health 20 to 10), built a pillar at 6 health and was shot dead on top of it by the skeletons, losing both iron pickaxes and its chestplate (fixed: with an archer in sight within 16 blocks there is no pillar, and it digs in even with a zombie 2.5 blocks off). Two minutes after the respawn, still at night and with stone tools, it went hunting and a zombie with a spear killed it (fixed: `waitOutNight()`: on the surface at night with no bed and less than two pieces of armour (a shield counts), it digs a covered hole and waits for morning). Not published |
| 19 | 15/24, 0 deaths, cut off after 58 minutes when the machine restarted | The furthest by far: the iron pickaxe at 9:00, iron armour at 22:42, a water bucket at 26:03, the diamond pickaxe at 28:01, obsidian at 35:13, the portal lit at 37:32 and into the Nether at 37:43, with no deaths (the bed was set aside after 3 turns without sheep, and a night was waited out in a covered hole). In the Nether it found a fortress and a blaze spawner but had no bow (it came after the Nether in the curriculum then), got 1 rod, and spent its last 20 minutes falling back from 9 to 13 blazes to take them one at a time, which never happened. Fixed: the bow and arrows come before the Nether, so any blaze in sight up to 32 blocks off is shot; after falling back from a crowd it holds that ground and takes on the ones that follow, and falls back again only after a minute; a spawner that can't be reached is tried again after 5 minutes; with no swing for 1.5 s in reach, the fight hits by hand. Before that, three loops it got out of slowly are fixed too: a furnace that would not go down in a one-wide tunnel (it now digs a nook beside itself), a spare stone pickaxe asked for with no wood (now only with sticks, planks or logs on hand), and an empty "Could not fill the bucket ()" when out of time |
| 20 | 13/24, 1 death, stopped by hand after 51 minutes to start recording 21 with the fixes below | The fastest start yet: the bed at 4:15 and the iron pickaxe at 6:03, armour and a shield at 13:41. Then the water bucket: from the surface it went for an aquifer 18 blocks down rather than the water round it, dug after it to y 2, and never filled the bucket (fixed: water is picked by how hard it is to get to, a block down counting 2.5 of walking). At y 6, mining, gravel caved in on it and it suffocated (fixed: an unbury reflex digs out what falls on it). Respawned 110 blocks off, it walked 100 back, then the pathfinder gave up planning the last 47 blocks and 40 down, and its iron pickaxe, chestplate, shield, bed and bucket despawned (fixed: the bot keeps a trail of where it walked and goes back for its things along it). It carried on without armour, shield or bed: a new iron pickaxe, the water bucket at 39:38 and the diamond pickaxe at 43:36, after a minute of "no dry ground within 48 blocks" on a cave floor by an underground lake (fixed: the dry-ground search looked at the 400 nearest ground blocks, all inside the rock) and four turns of iron ore 27 blocks down that it could not reach in the 30 s each block gets (fixed: it digs down to the ore's level first). It was looking for lava for the obsidian at y -28 when stopped. Not published |
| 21 | 10/24, 1 death, stopped by hand after 19 minutes to start recording 22 with the fixes below | Wood to the iron pickaxe in 7 minutes, the bed included: 10 milestones in 7. Then, in a mine at night, it went to bed underground: lying in bed its eyes were by the rock beside it, the unbury reflex took that for being buried, dug the rock out and stopped the night, and `sleepInBed` then answered "already asleep" three times (fixed: no reflexes while the bot is in bed, and a second call in bed sleeps on). Climbing back up it dug into gravel four times and dug 12 blocks of one column off its head, then suffocated in a wall (fixed: once more of the column is falling, as blocks or as falling blocks, it digs into the rock beside it and steps out; the climb turns away from a way with sand or gravel overhead). It got its things back, then asked 30 times for "1 more oak_log" for the shield's planks (fixed: the plan mines logs for the shield first). Not published |
| 22 | 14/24, 1 death, stopped by hand after 32 minutes to start recording 23 with the fixes below | The fastest yet to the diamond pickaxe: the bed at 6:42, the iron pickaxe at 9:20, armour and a shield at 16:26, a water bucket at 17:16 and the diamond pickaxe at 20:36, with a night slept through and no deaths. Then obsidian. The 21 lava sources it saw from a cave at y −2 had no dry spot beside them, so it dug down to y −54, where the search found no lava with air above it: a lake's sunken sources filled the 80 places looked at (fixed: the open-air test runs inside the search, and a ledge up to 3 over the lava will do). Its tunnels took a new random heading each turn, back over the same blocks (fixed: one heading, turning only where blocked). They ran into the deep dark, and a warden came up. The flee reflex ran 3 to 12 blocks and called it clear, and each new turn walked back to the lava, until the warden's sonic boom killed it and it lost the diamond pickaxe and the armour (fixed: a warden in sensing range is run from until it is out of range; its ground is kept off for good, whatever the gear; the plan climbs out and goes 64 blocks off; and tunnels and digs stop at sculk sensors and shriekers, the sign of the deep dark). Respawned with nothing, it set off back for the items, into the warden's reach (fixed: items on a warden's ground are left) |
| 23 | 11/24, 2 deaths, stopped by hand after 59 minutes | Wood to the diamond pickaxe's milestone in 36 minutes, with a bed and armour on the way. Then it drowned twice, at y 14 and y 48, on walks that went a long way under water with no air on the way (fixed: a walk that goes too far under water with no air is refused before it starts, and one sent in anyway turns back to the air it left; the flooded-tunnel reflex scenario) |
| 24 | 13/24, 0 deaths, 906 turns, stopped by hand after 37 minutes | The fastest yet to the diamond pickaxe, at 15:33 (food at 4:51, a bed at 5:45, the iron pickaxe at 8:00, armour and a shield at 11:31, a water bucket at 12:35), with no deaths. Early on it stood off a cow on a ridge for 7 turns (fixed: a harmless animal is fought on any footing, and one a fight can't get within reach of is passed over for 2 minutes). On obsidian it went for the same two iron ores at y 3 two turns running, 30 s each (fixed: blocks a walk could not get to are left be for 5 minutes, and one close by is mined to). Then it left its crafting table with one log, made sticks from the log down a mine, and could not make a table for a pickaxe; climbing out to fetch wood, it threw "no safe way up" under a gravel bed, every way, every turn, and the two plans went round for 850 turns in 12 minutes (fixed: climbUp tunnels out from under the gravel; a table is carried below 12 planks' worth of wood; and the stand-in goes somewhere else after five actions that each failed at once). The camera was steady: phase correlation over its 1,009 frames found a median shift of 0 px from one frame to the next and 0.6 sideways reversals over 4 px per 100 frames, all of them the bot itself going back and forth at the cow |
| 25 | 15/24, 1 death, ended after 54 minutes; no video | Food at 4:51, a bed at 5:26, the iron pickaxe at 7:22, armour and a shield at 11:50, a water bucket at 14:06, the diamond pickaxe at 16:03 and the portal at 33:49: 15 milestones, as many as recording 19, the most yet. Obsidian took 17 minutes: walks to lava 60 blocks down timed out again and again, and gravel buried the bot four times (a walk that times out now says what the pathfinder was doing). Then the bow, begun down there by the lava: 3 turns setting gravel down where the server would not take it, two minutes running from zombies and skeletons (20 health to 7), and a creeper killed it at 36:53, with everything (fixed: it climbs to the surface before starting on the bow, and a spot the server refused is not tried again). It came back with nothing beside a hill, dug itself a block down while walking, and stood there for 13 minutes, every walk moving 0 blocks (fixed: rock too slow to dig by hand is no way through, and `climbUp` jumps out of a hole; see the walking notes above). The run ended there through a debugging mistake: Node's inspector was attached to the running bot to look at it, a heavy query froze the process, and the server dropped the bot. No video was made |
| 26 | 12/24, 2 deaths, stopped by hand after 42 minutes to start recording 27 with the fixes below; no video | Eight milestones in 2:39 (the stone pickaxe at 0:56) and the iron pickaxe at 6:31. Armour and a shield took until 19:08: three tries at a spare stone pickaxe in two minutes failed the same way (no crafting table and no planks to make one), with a turn between each (fixed: not tried again within 10 actions of failing). 45 s after the armour, mining at y 14, zombies took the bot from 13 health to 2 in about 6 s while it fought one, and it died building up; the log kept only which reflexes ran (now, with debug output off, the last 30 s of debug lines are written to the log at a death). The bed at 31:25 and the water bucket at 34:51, filled in a flooded pocket at y 34. 38 s later it drowned there: the surface reflex's swim to the bank was stopped by the walk's own low-air guard (which then jumps straight up for up to 10 s, here under a rock roof), the reflex ran out of its 30 s, and the bot then ate with its head under water (fixed: that swim is the way out and the guard leaves it be, and the bot doesn't eat under water with air under 15). |
| 27 | 11/24, 1 death, 147 turns, stopped by hand after 25 minutes to start recording 28 with the fixes below; video kept, not uploaded | Eight milestones in 2:52, the iron pickaxe at 6:03, and armour and a shield at 9:19, the fastest yet (11:31 before); the bed at 13:04. 30 s later, at night, it ran from five mobs and got clear, was stopped getting into bed by a spider, ran again and could not get away (the pathfinder had to dig and build), and was caught by ten: eight zombies, a spider and a skeleton. It fought them from 14 health to dead in 7 s with 145 cobblestone on it: the debug lines kept at the death showed the hide reflex waiting for 6 health and turning the pillar down for the spider and the skeleton (fixed: a horde of five or more on the ground sends the bot up a pillar at once while the nearest is still 2.5 blocks off, or once running has failed, spider and skeleton or not; up there a spider that climbs up is hit from the top). It respawned at its bed, among the zombies, with nothing, ran from them and from creepers through the night, and then spent 9 minutes, 111 turns, walking back to the trees by one skeleton: each turn was stopped within a second or two as it came within 6 blocks in sight, and each flee was clear a block later (fixed: from an archer that has not shot, out to 10 blocks; and with no weapon, the place is kept away from until armed). |
| 28 | 15/24, 1 death, 760 turns, stopped by hand after 43 minutes to start recording 29 with the fixes below; video kept, not uploaded | Eight milestones in 3:28 (the stone pickaxe at 0:51), the bed at 6:05, the iron pickaxe at 7:24, armour and a shield at 12:03, a water bucket at 13:16, the diamond pickaxe at 17:02, obsidian at 26:37 (9½ minutes; 17 in recording 25) and the portal at 27:58 (33:49 before): 15 milestones, as many as the best before. Then the bow: climbing back up from y −58, water stopped the climb at y 5, and the plan for flint took the bot into a lake at y 19, under its rock roof. The surface reflex waited for 6 air (the open surface was 5 blocks across and 3 up) and then pushed straight at the surface: pressed up against the roof, it did not get out in 15 s and drowned, a drowned hitting it too (fixed: the way out is found through the water and swum cell by cell, level under the ledges, and the reflex starts with half as long again as that swim takes; a bot that has got out onto a bank no longer hops on over the far side). Its things lay 9 blocks of swimming from air (mapped from the server afterwards) and were given up as lost in a flooded cave (now a dive of 10 or less is made). It came back onto the crown of a tree whose trunk it had cut at the start, 6 blocks over the ground, and spent 450 turns there in 7 minutes, every walk "No path to the goal!" (fixed: shut in like that, a walk tries again with drops of up to 8 blocks). Fixed later from this run's log: the climb up from y −58 went at 13 steps a minute with a stone pickaxe kept for plain rock and 29 once it broke, and two turns of the obsidian stage went on spare stone pickaxes (once there is a diamond pickaxe it now digs everything, as a player's does); and with the bag full, five obsidian it cast and mined stayed on the ground (see drop junk) |
| 29 | 12/24, 0 deaths, 37 turns, stopped by hand after 16 minutes to start recording 30 with the viewer drawing the world below y 0; video kept, not uploaded | Wood at 0:40, the stone pickaxe at 1:03, torches at 3:57, the iron pickaxe at 7:13 (7:24 in recording 28), armour and a shield at 10:23 (12:03), a water bucket at 12:26 (13:16), the bed at 13:30 (set aside at 3:58 with 2 black wool, a bed needing 3 of one colour, and made once it had a third). Stopped as it set off down for diamonds: from there on the video would have been the bot in an empty sky again (see the viewer note under Running). |
| 30 | 10/24, 0 deaths, 24 turns, stopped by hand after 10 minutes to start recording 31 with the steady camera and the fixes found in recording 28's log; video kept, not uploaded | Wood at 1:52, the stone pickaxe at 2:15, torches at 3:51, the bed at 5:03 and the iron pickaxe at 6:18. |
| 31 | 7/24, 1 death, 31 turns, stopped by hand after 15 minutes to start recording 32 with the fixes below; video kept, not uploaded | Wood at 0:55, the stone pickaxe at 1:22, the furnace at 2:15 and food at 10:08. At 6:02, in daylight under a jungle canopy, a creeper took it to 14 health, and three zombies and two skeletons then killed it; it respawned and went on. At nightfall, with torches next and no bed, it dug in to wait out the night, 8 minutes in a hole (now it goes down a mine for the coal, and the iron after the bed, and makes the bed by day). Along a ravine the camera stood in the open beyond a rock fin, half the picture the fin's face and the bot behind it (fixed: the camera goes into rock but not out of it). Fixed alongside, from the bow runs: a feather search that went round on the spot until the server dropped the bot, and the climb out of a mine, which now goes straight up through solid rock, in half the time |
| 32 | 15/24, 0 deaths, 92 turns, stopped by hand after 30 minutes to start recording 33 with the fixes below; video kept, not uploaded | Wood at 1:21, the stone pickaxe at 1:48, the furnace at 2:27, food at 3:36, torches at 3:55, the iron pickaxe at 7:37, armour and shield at 10:17, the water bucket at 11:21 and the diamond pickaxe at 12:20, the fastest yet. With no sheep about it set the bed aside at 6:10 and made it at 29:22, when sheep turned up. Looking for sheep it dug through the roof of a flooded cave and fell 13 blocks, to 10 health (fixed: the pathfinder's dig-down move took water any depth below as a landing). Obsidian took 9:48 (from 12:21 to 22:09), most of it getting to lava: 39 blocks straight down, then walks through deepslate the pathfinder could not plan, and the portal was lit at 22:59, at y -53. Then, with the bow next, it climbed 100 blocks for chickens, set the bow aside, and could not find the portal again: "enter the Nether" only looked 32 blocks round (fixed: the bow is put off beside a deep portal, and the plan walks back to the portal it saved). The camera showed it on the grass by a hill from inside the hill (fixed: under the open sky it stays in front of rock) |
| 33 | 16/24, 0 deaths, 69 turns, stopped by hand after 37 minutes to start recording 34 with the fixes below; video kept, not uploaded | Wood and the table at 0:23, the stone pickaxe at 1:38, the furnace at 2:07, food at 4:11, torches at 4:28, the bed at 8:48 (sheep near the start this time), the iron pickaxe at 10:23, armour and shield at 15:51, the water bucket at 20:07, the diamond pickaxe at 23:06, obsidian at 28:49 (5:43 for all ten, about three casts a turn, against 9:48 in recording 32), the portal lit at 29:51 and through it at 29:59, with the bow put off beside the deep portal as planned. In the Nether it went about 190 blocks looking for a fortress, most of it east, laying over 200 blocks of stone as bridges over the lava sea, then spent four turns of 54 s each at one spot, travelling 0 blocks: by all signs each turn went on walking at netherrack across the lava for more bridge blocks, three 15-second tries, with no time left to travel (fixed: that restock gives up after 25 s and is not tried again from about there for two minutes). One turn failed on obsidian 5.1 blocks off, just out of reach (fixed: it steps up to a block a step or two away before calling it out of reach) |
| 34 | 13/25, 1 death, 104 turns, stopped by hand after 59 minutes to start recording 35 with the fixes below; video kept, not uploaded | Wood at 0:56, the stone pickaxe at 1:20, the furnace at 2:06, food at 2:56, torches at 3:13, the bed at 4:06, the iron pickaxe at 5:34 (the fastest yet), armour and shield at 9:51 and the water bucket at 12:28. The shield waited over a minute for planks: the bot had 4 oak planks and 2 acacia, and the recipe as minecraft-data lists it wants six of one kind (fixed: where the game takes any planks, any mix will do). At 15:15, in a cave at y -1, three skeletons, a spider and two zombies took it from 18 health to 8; it stopped running at 8, was cornered, and went from 8 to dead in 4 s with 186 cobblestone in its bag (fixed: once running has failed it takes cover at 10 health, not 6). It made its tools again and had the diamond pickaxe at 31:17. For obsidian it needed a third iron ingot, and the last raw iron was in a furnace that had run out of fuel: for 22 minutes it went back to that furnace each turn and waited the turn out beside it, coal in its bag, because the furnace's fuel reading never came and was taken as burning (fixed: the furnace block's lit state settles it, and with nothing to burn the raw iron is taken back out). It had the ingot at 54:00, then had no planks for a table, wore out its stone sword on a skeleton, and found water every way up from where it stood |
| 35 | 16/25, 1 death, 103 turns, stopped by hand after 73 minutes to start recording 36 with the fixes below; video kept, not uploaded | Wood at 0:56, the stone pickaxe at 1:24, the furnace at 2:17, food at 3:52, torches at 4:07, the iron pickaxe at 6:03, armour and shield at 11:19, the water bucket at 15:00, the diamond pickaxe at 18:23, obsidian at 27:08, the portal at 28:25, the gold helmet at 29:59 and into the Nether at 30:15. It saw a fortress 118 blocks off at 33:57, then spent seven turns 70 to 73 blocks from it in a soul sand valley, getting no nearer (stage runs started at that spot found the bot on rock 15 blocks over the fortress floor with no way down: it now digs down to it). At 41:15 a blaze attacked; the fight reflex stood 6 s under it with a stone sword and no bow, from 20 health to 12 (fixed: it gives up on a flyer out of reach with nothing to shoot it with), then it fell 9 blocks into lava, got out at 4 health, could not wall in (4 gaps) and burned to death at 41:34. Back in the Overworld it made its tools again, but at night mobs took it down to 2 health with no food left to heal on. From 60:16 to the end a skeleton two blocks below it, which never hurt it, set its flee off at the start of each turn, and each turn then waited two minutes for the skeleton to go (fixed: a mob the flee is clear of at once, without moving or being hurt, is left be; and at 6 health or less the bot stays in its hole while an archer is within 16 blocks) |
| 36 | 17/25, 1 death, 111 turns, stopped by hand after 58 minutes to start recording 37 with the fixes below; video kept, not uploaded | Wood at 0:37, the stone pickaxe at 1:08, the furnace at 1:37, food at 2:48, torches at 4:33, the bed at 5:33, the iron pickaxe at 7:12, armour and shield at 13:13, the water bucket at 14:46, the diamond pickaxe at 22:30, obsidian at 29:34, the portal at 30:02, the gold helmet at 31:54 and into the Nether at 32:12, with the bow put off beside its portal at the bottom of the mine. A fortress was in sight 55 s later, and at its spawner it killed 3 blazes with a stone sword for 1 rod in three turns. Then the blazes came faster than it could kill them: it walled in at 10 health, twice, the spawner kept spawning while it was near, there were 10 blazes within 20 blocks when the blaze skill came back, it walled in again at 3 health, and when the 120 s wait for calm ran out there were 16. The blaze skill fell back to take them one at a time, out of the walls, and the bot was killed at 41:31 (fixed: the bow comes before the Nether; with a bow and only blazes about the bot builds walls rather than digging a hole, and shoots from a window in them, as a player does from a bunker; seven or more blazes round a spawner mark it to come back to later; the skill rests in its walls rather than leave them below 16 health). Inside its walls the inventory-tidying reflex ran 17 times in 40 s (fixed: not inside a shelter, and a rest after each drop). It made its tools again, and was on the bow when it was stopped |
| 37 | 10/25, 2 deaths, 63 turns, stopped by hand after 34 minutes to start recording 38 with the fixes below; video kept, not uploaded | Wood at 0:27, the stone pickaxe at 0:54, the furnace at 1:40, food at 2:15, torches at 2:54, the bed at 3:31 and the iron pickaxe at 4:51, the fastest yet. Its iron armour was slow: it mined and smelted by a cave pool, and the surface reflex had it out once at 8 air. At 10:15 it drowned: at 9 air, 5 blocks of swimming from air, the reflex ran its 30 s and the bot was dead at 0 (fixed: digging steps out of the water stops for air under 10, and a block to be placed from under water looks up to 6 blocks up for a bank). It made its tools and an iron chestplate again by 20:13, then worked beside a cave spider spawner at y -6 for two and a half minutes, killed ten cave spiders in four fights, and was killed by seven at once at 23:52 (fixed: spawners are broken or left, see "Starting over after a death"). It respawned at the world spawn and never moved again: the pathfinder, from a bridging block placed just before the death, made no plan in the 10 minutes after (fixed, same section) |
| 38 | 12/25, 3 deaths, 80 turns, stopped by hand after 29 minutes to start recording 39 with the fixes below; video kept, not uploaded | Wood at 0:40, the stone pickaxe at 1:08, the furnace at 1:56, food at 3:30, torches at 3:45, the bed at 5:09, the iron pickaxe at 6:33, iron armour at 13:02 and the water bucket at 15:51. At nightfall at 9:26, down a mine at y 49, it could not put its bed down: no two-block floor within 12 blocks (fixed: it digs the bed a room two high out of the wall). Digging down for diamonds, it broke into a cave at y 44 full of water falling from a stream above: 22 of its last 45 turns stopped on the way to dry ground with "the route went under water and the bot was running out of air" (fixed: that walk allows the long swim and comes up for air on the way), and it drowned at 24:19 on its way up out of it, at the foot of the stream's fall at y 59, then there again at 25:42 and 28:12, after going back for its things. Its reflexes there ran out their 30 s, reporting the nearest air 5 blocks of swimming off; the spot built as a reflex scenario does not drown the bot, so the cause is not yet known (the next recording logs everything) |
| 39 | 13/25, 1 death, 78 turns, 72 LLM calls, stopped by hand after 40 minutes to start recording 40 with the fixes below; video kept, not uploaded | Wood at 0:31, the stone pickaxe at 0:57, the furnace at 2:30, food at 3:15, torches at 3:58, the bed at 5:17, the iron pickaxe at 6:29, armour at 11:17, the water bucket at 19:11 and the diamond pickaxe at 24:32. At nightfall, down a mine, it dug a room for its bed out of the wall and slept, as recording 38's fix meant it to. Making obsidian, it took a bucket of lava from a pool while standing in a pocket at the pool's level; the pool ran back in, and it burned to death at 30:43 in about 3 s, losing everything, the diamond pickaxe with it (fixed: the block-lava reflex). It made its tools again, but its stone pickaxe broke in rock at y 60, with the trees at y 72. It then dug stone by hand, with 67 cobblestone in its bag, and its walks were stopped 25 s in (fixed: it builds up with cobblestone beyond 24, towers go higher than 3, and digging by hand gets 50 s). For its last six turns it "broke" 3 logs a turn that were out of reach and none dropped (fixed: see walking, under Base skills). Earlier, in the obsidian stage, one walk stood 16 s digging a granite block with a diamond pickaxe; the cause is not yet known |
| 40 | 16/25, 1 death, 171 turns, 161 LLM calls, stopped by hand after 90 minutes to start recording 41 with the fixes below; video kept, not uploaded | Wood at 0:39, the stone pickaxe at 1:03, the furnace at 1:46, food at 2:57, torches at 3:15, the bed at 4:09, the iron pickaxe at 8:27, armour and shield at 14:58, the water bucket at 20:59, the diamond pickaxe at 22:50, obsidian at 28:21, the portal at 29:43 and into the Nether at 37:04, with the gold helmet and the bow set aside: no gold ore in reach, and its climb out of the mine for the bow found water every way up at y 16 and again at y 55 (fixed: it swims up through water over it; the lake check). In the Nether, in an iron chestplate alone and with a stone sword, it went to and fro along one line 190 blocks long for four turns looking for a fortress (fixed: the search keeps off its own trail; the fortress-trail check). Three hits from an enderman took it from 14.5 health to 3; it pillared up, and a ghast set it alight on the pillar. It burned to death at 44:18 (fixed: down off the pillar into a hole when a ghast or blaze sees it; an iron sword, leggings and boots before the Nether). It respawned at night with nothing, waited for morning in a hole for 7 minutes, and by then its things had despawned. It made a stone pickaxe, a sword, food and a shield, but ran out of iron for the chestplate, and went back for its portal 120 blocks under a pond: four turns in the pond, "No safe way down ... water" (fixed: out onto the bank first; the pond check), then three and a half minutes by the portal's middle row, "Found no way there" (fixed: it makes for the bottom row; the portal check), with five stone pickaxes made in between for gold ore that wanted an iron one (fixed: the iron one). It went back up for wood, back into the pond, and was stopped there |
| 41 | 17/25, 0 deaths, 275 turns, 259 LLM calls, stopped by hand after 103 minutes to start recording 42 with the fixes below; video kept, not uploaded | Wood at 1:55, the stone pickaxe at 2:22, the furnace at 2:57, food at 23:33, torches at 24:15, the bed at 26:08, the iron pickaxe at 27:32, armour and shield at 30:53, the water bucket at 34:21, the diamond pickaxe at 42:09, obsidian at 62:02, the portal at 62:11, the gold helmet at 80:16 (set aside at 66:05 with no gold ore in reach, done when some came in sight) and into the Nether at 82:27, with no death in the whole run. Food took 20 LLM calls: a chicken 21 blocks off held it in a hole one block deep under oak leaves for seven minutes, replanning one diagonal jump past the corner (fixed: no diagonal jump up past a solid corner; the corner-jump check), and night fell; it waited the night out in a covered hole. In the morning, with no armour, it ran from creepers 36 times in about four minutes (fixed: a creeper back after three runs from it is fought at full health with a sword; the creeper-stalker scenario). The bow was set aside at 78:29 after 17 turns, with 32 arrows made and one string short of the bow: no chickens or spiders found. Also fixed from its log: 80 runs of the leave-water reflex in under three minutes at one bank, each "swam to dry ground" at the same spot by the bank (a landing now counts only once the bot stands steady on the bank); lava bucket fills tried from three stands in a row diagonal to the lava, with no clear line to it (see `makeObsidian`); a full bag that failed the mining of four iron ores in 13 s and a craft of planks (see drop junk, and the crafting check's full-bag case); and gravel for flint broken by hand, 12 to 22 blocks a 51 s turn (see `makeArrows`). In the Nether it looked for a fortress for 13 minutes; its last two calls went 134 blocks south and then 112 west, the second on a bridge of its own blocks across a soul sand valley. It ran out of blocks on a block 2 over the end of its own bridge, with the nearest rock it could see across the air, and in its last 7½ minutes called the search and explore 143 times without moving more than 3 blocks (fixed: out of blocks with none in reach, it walks on foot to the nearest rock, back along its bridge here, and digs more; see `findFortress`) |
| 42 | 15/25, 2 deaths, 493 turns, 474 LLM calls, stopped by hand after 99 minutes, stuck (see below); video kept, not uploaded | Wood at 0:31, the stone pickaxe at 0:55, the furnace at 1:43, food at 3:11, torches at 3:52, the bed at 4:18, the iron pickaxe at 8:13, armour and shield at 13:38, the water bucket at 16:27, the diamond pickaxe at 18:01, obsidian at 39:44 and the portal at 39:54. The gold helmet was set aside at 42:31 with no gold ore in reach, and the bow at 43:50 with no chickens or spiders found; back to the helmet at 48:29 with gold ore in sight, it was set aside again at 50:32 (fixed: with the gold for it carried, three times the turns; see the curriculum). Digging down at y 23 it broke into a cave and fell 24 blocks, pouring its water bucket to land unhurt; a new turn started mid-fall, and a stalactite fell on it at 51:25 (fixed: no turn while falling, and pointed dripstone is not ground to dig down onto; see `digDown` and the fall reflex). Its things were 88 blocks off and 26 under the ground, with no pickaxe to dig there ("Could not find a way to the death spot"). It waited the night out in a hole, made its tools and an iron chestplate again, and went hunting from y -31 for sheep seen at y 93: five `travelTo` calls of 2 to 7 blocks each through the rock, 5 minutes (fixed: `travelTo` climbs up first). Down to 8 health from skeletons and then to 3, it hid in a hole; after 90 s by day it came out at 3 health with the skeleton just past 16 blocks, and was shot dead 16 s later, at 87:03 (fixed: in a hole at 6 health or less it waits until no archer has been within 24 blocks for 20 s; the hole-archer-steps-back scenario). Back with nothing, it walked to a cave under a hill 20 blocks below the trees, and spent its last 339 turns there, under 5 minutes, every walk "No path to the goal!" after 96 places: shut in by stone with no pickaxe, it never dug by hand (fixed: with no way to a block over its head from under rock it climbs up out of the rock, by hand if it must, and the next call climbs on first; `explore` does the same, and digs on by hand where its search finds no way at all but through rock; the cave and cavex checks) |
| 43 | 17/25, 0 deaths, 94 turns, 82 LLM calls, stopped by hand after 67 minutes, stuck (see below); video kept, not uploaded | Wood at 0:54, the stone pickaxe at 2:08, the furnace at 2:45, food at 4:27, torches at 5:10, the iron pickaxe at 9:18, armour and shield at 13:49, the bed at 18:57 (set aside at 8:06 with no sheep found), the water bucket at 19:19, the diamond pickaxe at 21:15, obsidian at 30:34, the portal at 31:51 and the gold helmet at 34:40; the bow was set aside at 38:25 with no chickens or spiders found, and it went into the Nether at 40:02, with no death in the whole run. Four `findFortress` calls north brought a fortress into sight at 42:48 and the bot to it at 46:25. At the blaze spawner the reflexes killed two blazes but picked up no rods; it hid at 7 health from five of them, and at 52:07 dug in again at 10 health, burning, from two more. It had eaten its last mutton; with food at 17, under the 18 that health needs to come back, it sat in the hole for 9 minutes, burning down from 9 health to 6, its planner calling for blaze rods three times ("healing in the reflexes' shelter: health 6 → 6") with 2 rotten flesh in its bag. A fourth plan walked it out; it caught fire with nothing in view, and walled itself in at 0.4 health, with a blaze 28 to 31 blocks off and no way for health to come back (fixed: hurt, with food under 18 and nothing better, it eats rotten flesh or raw chicken, never a spider eye, as a player does in a pinch, the rotten-flesh-to-heal scenario; and the planner goes back through the portal for food when it runs out in the Nether, and stocks some before, while animals are about). Also fixed from its log: a zombie fought with a block of dirt in hand for 2 s (the sword now goes back in hand within half a second; see fight), and a call for the leggings and boots that ran out of time with raw iron gained read as a failure (the planner keeps at it). |
| 44 | 17/25, 1 death, 76 turns, 64 LLM calls, stopped by hand after 51 minutes to start recording 45 with the fixes below; video kept, not uploaded | Wood at 0:36, the stone pickaxe at 1:04, the furnace at 1:35, food at 2:33, torches at 3:14, the bed at 4:04, the iron pickaxe at 5:43, armour and shield at 9:24, the water bucket at 11:29, the diamond pickaxe at 13:42, obsidian at 19:13, the portal at 19:57 (the earliest of any recording) and the gold helmet at 22:40, with no death and nothing set aside on the way. For the bow it broke 71 gravel over three turns for 8 flint and found no chickens. In the sea at 30:30 a drowned killed it: with its air back and its head out, the surface reflex spent 30 s trying to climb a bank, the drowned hit it while the fight reflex waited, and the surface reflex cut the fight short again (fixed: once the head is out, a fight can cut in; the pool-drowned check). It got its things back in two trips, slept the night out at 33:49, and the bow was set aside at 35:15 "after 11 turns without progress", only 4 of them on the bow (fixed: turns on something else don't count; unit-tested). Into the Nether at 37:48 with a bow, 2 arrows, 2 feathers and 8 flint, the arrows they make never crafted (fixed: arrows from what it carries, whatever the stage; the crafting check's arrows case). A fortress came in sight at 38:44 and it reached the spawner at 40:39. From 41:04 to 44:45 six blazes died by it, killed with the sword and its 2 arrows, for 1 rod (a look at each death spot found nothing lying there: a blaze drops a rod half the time). At 45:25, with 8 blazes round the spawner, it left for another one 26 blocks off; from then on it hid from 4 to 9 blazes at a time, healed, came out and hid again, down to 7 health, with no more kills (the blaze-crowd loop, not fixed yet) |
| 45 | 13/25, 1 death, 121 turns, 101 LLM calls, stopped by hand after 63 minutes to start recording 46 with the fixes below; video kept, not uploaded | Wood at 0:58, the stone pickaxe at 1:30, the furnace at 1:58, food at 3:05, torches at 3:48, the bed at 7:49, the iron pickaxe at 9:19, armour and shield at 17:45 (17 LLM calls; three clicks in its own inventory the server never answered, not fixed), the water bucket at 18:21 and the diamond pickaxe at 21:29. From 26:24, in an iron chestplate with a shield and an iron sword, it ran from creepers 21 and then 30 blocks, 24 more from a skeleton and a creeper (health 20 to 12) and 30 from four more mobs (to 10), into a cave. There it built a 3-block pillar under the roof, with a block jutting out 2 up beside it, and a zombie on that block hit it from 8 to dead at 27:15 while it ate twice on top (fixed: the pillar as high over the ground beside it as over its foot, a block more against zombies, none where the roof leaves no room; no eating up a pillar a mob on foot is hitting; a shield counts as armour for the creeper fight, and where it can't back away it waits out the blast behind the shield: the pillar-cave, creeper-shield and creeper-shield-tunnel scenarios). It respawned with about 290 blocks of its trail between it and its things; ten turns to get them back fell short (sand that buried it, water, a husk, two archers and no weapon), the last at 35:15 with "Too late: the dropped items despawn after 5 minutes". After a night in a hole, 12 turns from 43:20 went back and forth between a furnace it couldn't make and stone it couldn't find, 5 of them told "Try explore() first" (fixed: it explores; unit-tested), the search filled with stone on a sea bed too deep to dive for (fixed, not tested). From 47:34 a creeper drove it off its work 11 times in 2 minutes: of the two duels for a creeper back after three runs, one stood 6 blocks off it for 15 s without a swing and the other ended within 2 s (why is not logged), and the last run ended in its blast at 49:31, 20 to 7 health (fixed for a creeper that holds back: it walks up to it, tested in creeper-holds-back; the log doesn't show the mine's shape, so the fix for a dead end with no shield, standing and hitting it, is tested in creeper-tunnel-bare, see above). Then 9 hunting turns in 5 minutes for one rabbit, and a second night in a hole from 56:46 |
| 46 | 16/25, 0 deaths, 117 turns, 103 LLM calls, stopped by hand after 59 minutes, stuck beside its portal (see below); video kept, not uploaded | Wood at 0:35, the stone pickaxe at 0:55, the furnace at 1:48, food at 2:56, torches at 3:38, the bed at 5:54, the iron pickaxe at 6:54, armour and shield at 11:42, the water bucket at 12:58, the diamond pickaxe at 16:45, obsidian at 25:07 (15 LLM calls), the portal at 25:23 and the gold helmet at 28:08, with no death and nothing set aside on the way; iron leggings and boots followed at 30:25. At 29:34 it put 9 raw mutton in a furnace with nothing to burn (fixed: no fuel, nothing goes in; the crafting check's nothing-to-burn case). The bow came at 37:33 and 8 arrows at 37:42. At 39:37 a dig for gravel, for more flint, failed "There are no defined chest locations!": the bag was nearly all things it keeps, 123 cobblestone, 63 cobbled deepslate and 11 dirt among them; making room threw out the few cobblestone over what it keeps (1, 3, then 2), a slot each time, and the stone dug on the way to the gravel filled it again (fixed: room for two, the bulk thrown out too when it must be, never what is being dug; flint counts as gravel; the full-bag check). With no chickens found for feathers the bow was set aside at 43:22, 8 of 32 arrows made, and it went back down to its portal. It never got in: from 46:53 to 59:11 it walked at it 14 times, each standing 20 s beside it ("pathfinder: 6 plans, the last success with 4 moves; standing"), climbed to the surface and back three times and failed to put its bed down there the same way, until stopped. The portal was lit (the server's own block tests); the one cell beside its bottom row was a block high, dirt over it, a pit under it, falling water beside the dirt. The same spot, its region file copied into a test server, let a fresh bot with the same bag in within 10 s, so what held its pathfinder is not known; `climbUp`, digging and jumping by itself, got it out of there each time (fixed for a walk in that fails, whatever the cause: `enterPortal` opens the doorway itself and steps in with the keys; the portal-door check) |
| 47 | 17/25, 0 deaths, 159 turns, 138 LLM calls, stopped by hand after 72 minutes, stuck at a portal that had gone out (see below); video kept, not uploaded | Wood at 0:41, the stone pickaxe at 1:02, the furnace at 1:34, food at 7:17 (11 LLM calls, after sheep across a lake: fixed, see the lake check), torches at 8:02, the bed at 8:43, the iron pickaxe at 10:10, armour and shield at 14:22, the water bucket at 17:58 (two calls of 57 s on one walled-in pool: fixed, the bucket check), the diamond pickaxe at 19:57, obsidian at 25:19 (7 calls) and the portal at 27:35, with no death on the way. With no gold ore near, the gold helmet was set aside at 29:21; iron leggings and boots were on by 42:02, and the bow was set aside at 44:49, with 34 arrows made (6 chickens killed for feathers) but only 1 of the bow's 3 string (no spiders by day). It went back to the helmet at 47:23 with gold ore in sight, had it at 48:42 and was in the Nether at 49:02, a blaze spawner in sight 83 blocks off. Within 14 s its first walk there had tunnelled through the side of the portal it came in by, and the portal went out (fixed: a lit portal's frame is never dug, and `enterPortal` lights a portal that has gone out; the portal check). At 52:48 a wither skeleton took it from 15 health to 8 and it hid; two blazes died, and it had 1 rod by 57:20. Out of food, it set off back for some at 57:26 with 11 raw chicken, a furnace and 7 coal in its bag (fixed: it cooks them where it is; the Nether cooking check), got to where the portal had been at 59:50, and from there was sent back to the same spot and to "climb to the surface" turn after turn until stopped at 72:16 (fixed: the scripted rules read the dimension from the position line). Camera: of its 4879 picture pairs, 304 (6.2%) went one way and straight back, 3 pixels or more each way at 192 by 108, against 214 of 4096 (5.2%) in recording 46; nearly all were in caves, where the picture changes a lot in the second between two pictures, so recording 48 takes two a second |
| 48 | 13/25, 2 deaths, 111 turns, 88 LLM calls, stopped by hand after 64 minutes, stuck swimming for water (see below); video kept, not uploaded | Wood at 0:48, the stone pickaxe at 1:15, the furnace at 2:03, food at 3:32, torches at 4:13 and the iron pickaxe at 8:49; with no sheep found the bed was set aside at 7:30, and an iron chestplate was on at 11:46. From 12:33 creepers drove it off its work 20 times in under 5 minutes; it killed one with 4 sword hits at 13:57. At 17:16, at night, running from a creeper with a zombie on its heels ("still cornered by zombie" four times in 8 s, health 18 to 14, 10 and 4), the zombie killed it (fixed: with the creeper more than 3 blocks off and a melee mob within 3 that has kept up for 10 s, it turns on the mob; the creeper-zombie scenario, which passed on the code before too, see above). Six turns to go back for its things, 68 blocks off, came to nothing ("Could not find a way to the death spot" three times, a spider, health down to 5), and at 19:48, at dawn, in water with 1 health, food 17 and nothing to eat, a spider killed it again, carrying nothing. The next turns walked to that second spot, where nothing lay ("picked up 10 dirt, 8 cobblestone"), and the first death's iron pickaxe, iron chestplate, stone sword and 213 cobblestone were left to despawn (fixed: a death that drops nothing keeps the spot of the one before; the death-spot unit test). It made everything again: the stone pickaxe at 22:36 and the sword at 25:58, a night in a hole from 29:37 to 38:21, the iron pickaxe at 41:53, the bed at 42:50, armour and shield at 47:11, the water bucket at 47:58 and the diamond pickaxe at 51:20, with 6 diamonds mined. It had cast 5 obsidian by 56:13 when gravel fell into the cup between the lava and the water, and the water went under it (fixed: no cup under gravel or sand; the findMould unit test). With an empty bucket, from 58:16 to 64:21 it swam for water 8 blocks into a flooded passage in 15 turns running; each time the surface reflex called the action off at air 11 or 12 and nothing marked the pool, until stopped (fixed: the walk turns back at air 15 and the pool is left be; the bucket-dive scenario). Camera: 214 of its 8294 frame pairs (2.6%) went one way and straight back, at two pictures a second; every second picture alone, 237 of 4147 (5.7%) |
| 49 | 18/25, 3 deaths, 187 turns, 160 LLM calls, stopped by hand after 131 minutes, stuck digging down to its portal by hand (see below); video kept, not uploaded | Wood at 0:37, the stone pickaxe at 1:00, the furnace at 1:40, food at 2:55, torches at 3:33, the bed at 4:23, the iron pickaxe at 6:08, armour and shield at 10:48 and the water bucket at 16:52. At 19:05 it drowned under a lip of mud in the swamp pool it had filled the bucket from (fixed: see the leave-water reflex), and its things despawned 36 blocks short of it as it dug back to them along its trail under the ground (fixed: the trail is only for a spot under the ground). It made its gear again; the diamond pickaxe came at 42:07, obsidian at 56:42, the portal at 57:13, the gold helmet at 59:48 and the bow at 72:39, and it went into the Nether at 76:13 with a fortress in sight 109 blocks off, which five `findFortress` calls brought it to. Its walks round the fortress dug netherrack (168 blocks in one call), and between 83:45 and 88:18 its diamond, stone and iron pickaxes went one after another, worn out (none was dropped; about 1,300 blocks had come into its bag in the 42 minutes it had the diamond one), and with 13 cobblestone, 3 sticks and a crafting table carried it went the 13 minutes to its death without one, its walks timing out where the way needed digging (fixed: the planner makes a stone one from what it carries, at any stage, and a spare when the last one has 20 uses left). In 24 calls for blaze rods the reflexes killed two blazes, and it had 2 rods by 98:59. At 101:13 two wither skeletons came at it at full health, then a third: it fought, ran, turned to fight and ran again ("still cornered" at 13 health), and they killed it in 12 s, its four swings spread over two of them (fixed: three wither skeletons, or two with a blaze about, now send it up a pillar four high at any health, where it hits them leaning over the edge and shoots those it can't reach; see the wither skeletons above). It came back to life in the Overworld at night with nothing, dug in until morning, then dug down by hand toward its portal, 130 blocks below; a skeleton shot it in a cave at y 30 at 114:53, and it dug on by hand to y -1 until stopped (fixed: a pickaxe first; see the gear dropped in the Nether). Camera: 634 of its 15928 frame pairs (4.0%) went one way and straight back, at two pictures a second; every second picture alone, 547 of 7964 (6.9%), with the view from the bot's eyes swinging as it dug through a swamp's trees at 62.6–64.7 min (fixed, see the camera above) and the camera up against netherrack for two pictures at 83.5 min (fixed, see the camera above) |
| 50 | 17/25, 2 deaths, 135 turns, 118 LLM calls, stopped by hand after 77 minutes to start recording 51 with the fixes below; video kept, not uploaded | Wood at 0:52, the stone pickaxe at 1:35, the furnace at 2:05, food at 4:04, torches at 4:44, the bed at 7:01, the iron pickaxe at 9:21, armour and shield at 14:12, the water bucket at 17:22 and the diamond pickaxe at 22:50. Obsidian came at 30:24 (9 LLM calls); at 27:40 it came down onto its stand as it poured and stood in its own lava, 20 health to 9 (fixed: see the `makeObsidian(n)` row). The portal was lit at 30:51 and the gold helmet on at 34:14, with no death on the way. It climbed 120 blocks up from its portal for the bow and set it aside at 38:05 as it came out, without a turn spent looking (fixed: see the bow paragraph), then went back down and entered the Nether at 45:48. There, at 46:07, it lost 9 health burning in a crimson forest with nothing in its log (now logged: see the hurt log), ran from piglin brutes three times between 48:40 and 49:06 while the full-bag reflex dropped 252 netherrack, and by 50:17 the fortress search had taken it 130 blocks south over the lava sea on its own bridge, where it ran out of blocks holding 8 basalt and went to and fro for six minutes (fixed: one list of bridging blocks). At 58:54 it set off for a spawner 56 blocks off, a bastion's, wore its diamond pickaxe out digging netherrack towards it with a stone one in the bag, and at 60:34 a piglin brute killed it with its iron sword, iron chestplate and leggings, shield and gold helmet on it (fixed: only a fortress's spawner; netherrack dug with the stone pickaxe). Back in the Overworld it made a stone pickaxe and went back through the portal at 65:23 with no sword or armour, found there that its gear lay among the brutes, and searched for a fortress bare until a piglin shot it at 72:23 (fixed: the den is checked before the portal, and a bare bot goes home to re-arm). It then set off back through the portal again for the netherrack and wart blocks it had died with (fixed: no portal trip for common blocks). |
| 51 | 17/25, 0 deaths, 108 turns, 79 LLM calls, stopped by hand after 70 minutes, stuck in its walls by a blaze spawner (see the last column); video kept, not uploaded | Wood at 0:31, the stone pickaxe at 0:55, the furnace at 1:38, food at 3:01, torches at 3:43, the bed at 5:38, the iron pickaxe at 7:16, armour and shield at 12:21 and the water bucket at 13:17. The bow took 11 turns with no chickens or spiders found and was set aside at 28:00 (its iron pickaxe wore out on the way and was remade by 27:46); the diamond pickaxe followed at 29:55, obsidian at 38:20 (12 LLM calls), the portal at 38:56 and the gold helmet at 42:13. It was in the Nether at 42:47 with no death on the way, and had a fortress in sight at 46:36. By the spawner it killed two blazes with the sword at 49:36 (2 health lost) and had 1 rod; at 52:36 it walled in at 3 health, and ate its last food, a cooked chicken, at 52:45. It stood in its walls for five minutes at 11 health and 17 food (fixed: see the turn wait), went back into its blaze code for 48 s with no new plan (fixed), then planned at 58:54 to go back through the portal to eat; the mend-walls reflex stopped that walk at its first block 21 times in 10 minutes (fixed: see mend walls), until the run was stopped at 69:40 |
| 52 | 16/25, 0 deaths, 121 turns, 78 LLM calls, stopped by hand after 66 minutes, stuck in its walls by a blaze spawner (see the last column); video kept, not uploaded | Wood at 0:45, the stone pickaxe at 1:14, the furnace at 2:02, food at 2:57 and torches at 3:31. No sheep were found for the bed, set aside at 5:48 and again at 16:35; the iron pickaxe came at 7:15, armour and shield at 11:04 and the water bucket at 17:12. The bow took 12 turns in a thick oak and birch wood with no chickens or spiders found (16 arrows of 32) and was set aside at 25:42; the bot then dug 76 blocks straight down in one turn, mined 4 diamonds and had the diamond pickaxe at 27:51. Obsidian at 34:23, the portal at 34:32 and the gold helmet at 37:02; it was in the Nether at 37:13 with no death on the way and a fortress round the portal. By a blaze spawner 80 blocks off it killed 7 blazes with the sword between 38:49 and 44:58 (walling in twice and digging in once, down to 4 health at the worst) and picked up 1 rod; walled in a third time at 45:24, it ate its last food at 45:26. At 47:25 it planned to go back through the portal to eat, and the mend-walls reflex stopped that walk within a second 38 times in 19 minutes, a turn every 30 s, until the run was stopped at 66:27 (fixed: see mend walls). Its pictures reverse at 350 of 8513 frame pairs (4.1%), twice recording 51's; the worst stretch, 21 to 27 minutes in, is the bot hunting chickens through that wood, the camera jumping from gap to gap between the trunks and leaves |
| 53 | 18/25, 0 deaths, 227 turns, 209 LLM calls, stopped by hand after 86 minutes, in tunnels at the Nether's bedrock 78 blocks from its portal (see the last column); video kept, not uploaded | Wood at 0:55, the stone pickaxe at 1:33, the furnace at 2:13, food at 2:56, torches at 3:40, the bed at 4:41, the iron pickaxe at 6:32, armour and shield at 9:26 and the water bucket at 10:36. The bow came at 21:01 (20 LLM calls), the diamond pickaxe at 23:50, obsidian at 32:32 (11 LLM calls), the portal at 32:43 and the gold helmet at 35:14. It was in the Nether at 35:32 with no death on the way, carrying 13 raw chicken and 3 raw mutton besides 6 cooked, with a furnace and 15 coal in its bag, and ate 10 of the raw ones there (fixed: see `cook for the Nether`). At 42:20 it walled in on its own pillar 32 blocks over a drop, 6 blocks from a blaze spawner, and shot 5 blazes from a window in the walls by 44:51, but no rod fell where it could get it. It stayed in those walls 10 minutes while the blazes about went from 2 to 19, with no rock round a pillar to tunnel off into (fixed: see the covered way in the `killBlazes(n)` row); at 52:38 its walls went back up with a gap, and it burned to 6 health by 53:09 and dug in. Out of food, it set off back to its portal at 59:31, 404 blocks off, through a basalt delta; its diamond pickaxe wore out tunnelling at 66:08 and its iron one at 67:08, and it made a stone one. From 63:16 to 85:29, 78 of its travel turns got nowhere, each stopped at the first cell of its tunnel by lava beside it (fixed: see the `tunnel` row), and the rest went 2 to 50 blocks; it went down to y 8 by 79:02 and to the bedrock at y 4, and was 78 blocks from its portal from 82:21 until the run was stopped at 86:04. Its pictures reverse at 502 of 10873 frame pairs (4.6%); the worst stretch, 63 to 66 minutes in, is that basalt delta, the camera popping in and out of the columns (fixed: see the camera paragraph on recording 53) |
| 54 | 17/25, 1 death, 97 turns, 74 LLM calls, stopped by hand after 77 minutes, back in the Overworld after a death in a fortress (see the last column); video kept, not uploaded | Wood at 0:52, the stone pickaxe at 1:12, the furnace at 1:39, food at 3:11, torches at 3:56, the bed at 4:38, the iron pickaxe at 5:36, armour and shield at 9:32 and the water bucket at 11:02. It slept through its first night, so it came to the bow by day: 32 arrows by 16:54, but 2 of the 3 string, no spider about, and it set the bow aside at 17:50 (fixed: see the bow paragraph under Curriculum). The diamond pickaxe came at 19:43, obsidian at 26:01 (8 LLM calls), the portal at 26:25 and the gold helmet at 29:12, and it was in the Nether at 29:23 with no death on the way. From 34:20 to 40:00, on a bridge one block wide with a ghast 19 to 32 blocks off, it was walled in three times and went 3 blocks: each time it waited 2 minutes in the walls at full health, its next turn dug out and went a block, and the walls went up again (fixed: see the `fight from cover` and `strike a fireball` rows). It saw a fortress at 48:34 and reached it at 49:27 with only a sword; it hid from blazes four times in 3 minutes, then waited 3 minutes in its walls with 1 blaze rod while 7 to 12 blazes gathered, none shot, and left them at 56:26. At 61:58 two blazes set it alight, from 20 health to 6 in 15 s; walled in, it ate raw chicken and was at 10 health 5 minutes later (fixed: see the eat row), when a turn sent it back for food; walled in again by the next blaze, it waited 5 minutes more, and a wither skeleton killed it in the fortress at 72:30 (it lost 36 arrows). It respawned in the Overworld at night and was stopped at 77:18. Its pictures reverse at 267 of 9815 frame pairs (2.7%) |
| 55 | 17/25, 1 death, 145 turns, 121 LLM calls, stopped by hand after 97 minutes, back in the Overworld after a death in a fortress (see the last column); video kept, not uploaded | Wood at 1:20, the stone pickaxe at 2:21, the furnace at 3:09, food at 4:23, torches at 5:08, the bed at 6:14, the iron pickaxe at 7:44, armour and shield at 13:42 and the water bucket at 16:12. It stayed up its first night for spiders while the bow still wanted string, but each call looked 40 blocks round and twice 40 blocks off at random, and from sunset at 20:57 to 27:40 every call came back "no spiders or cobwebs in sight"; it slept at 27:45 and set the bow aside at 32:01 after 24 turns (fixed: see the bow paragraph under Curriculum). The diamond pickaxe came at 35:22, obsidian at 41:22 (8 LLM calls), the portal at 42:10 and the gold helmet at 44:53, and it was in the Nether at 47:05 with no death on the way. At 61:48 the hide reflex found no plan in a fortress ("hole nether_bricks takes too long to dig by hand", with a diamond pickaxe in the bag; fixed: the hole is planned with the best tool carried), and at 65:49 and 70:43 it tunnelled off north from 6 and then 9 blazes round its hole. Walled in at 7 health at 73:08, it ate to 15, and the walls came down at 19 health 30 s after they went up, with two blazes and two wither skeletons outside: 19.7 to 6 health in 3 s, and a wither skeleton killed it at 73:52 with 35 arrows, its diamond pickaxe, iron sword, shield, gold helmet and iron chestplate (fixed: wither skeletons count with blazes as a crowd, see the `dig-out` row). It respawned in the Overworld at night, dug in until 78:54, hid from a witch at 3 health, made a stone pickaxe at 84:31, and went back through its portal at 93:30, at 3 health with no sword or food (fixed: see "Starting over after a death"); its death spot was 843 blocks from there with no way found, and it came back for food at 94:11. Three turns then waited 15 s each in the portal it had just come out of, as a player is not taken again until it steps out (fixed: see the `enterPortal()` row), and it climbed away from the portal until the run was stopped at 97:10. Its pictures reverse at 519 of 12200 frame pairs (4.3%); the worst stretch, 18 to 28 minutes in, is chicken hunts and the night spider search in birch and oak woods on hills, the camera swinging round the trunks |
| 56 | 18/25, 0 deaths, 330 turns, 311 LLM calls, stopped by hand after 91 minutes, stuck at a gap in its own tunnel on its way back to its portal for food (see the last column); video kept, not uploaded | Wood at 1:57, the stone pickaxe at 2:30, the furnace at 3:33, food at 5:52, torches at 6:36, the bed at 9:37, the iron pickaxe at 11:03, armour and shield at 15:39 and the water bucket at 16:44. The bow came at 26:03 (12 LLM calls), the diamond pickaxe at 29:12, obsidian at 35:42 (8 LLM calls), the portal at 36:23 and the gold helmet at 41:29, and it was in the Nether at 43:37 with no death on the way. It saw a fortress 101 blocks off at 47:12 and had its first blaze rod at 57:17 and 3 by 61:12, shot with its 32 arrows and struck down by the reflexes; then, out of arrows, it walled in beside the spawner at 62:19 and struck at blazes through windows in the walls for 8 minutes, killing 6 and dashing out twice for a rod: 5 rods. At 70:25, with 20 blazes round the walls, it set off through the rock, was cut off, hid in holes twice and came down to 4 health, and at 73:20 it was out of food, which it had eaten in the walls (12 meals in 11 minutes). It set off for its portal, about 590 blocks back, travelled 345 blocks in four calls (walled in once on a perch one block wide with a ghast 63 blocks off), and at 77:09, 226 blocks from it, its tunnel stopped at a drop it had nothing to bridge with: its netherrack, basalt and blackstone were gone, and its 63 nether bricks were not on the list of blocks to build with. For the next 14 minutes, 167 calls went 0 or 1 blocks each, until the run was stopped at 90:55 (fixed: nether bricks, basalt and blackstone are blocks to build with for the tunnel and the pathfinder, and a gap with nothing to bridge it digs some out of the rock round about; see the `travelTo()` row). Its pictures reverse at 284 of 11562 frame pairs (2.5%): 1.6% in the Overworld and 3.2% in the Nether; the worst stretch, 27 in 100 pictures about 55 minutes in, is the pillar, hole and walls by the spawner, the bot behind the fortress's nether-brick walls |
| 57 | 12/25, 0 deaths, 248 turns, 103 LLM calls, stopped by hand after 42 minutes, stuck in a flooded cave (see the last column); video kept, not uploaded | Wood at 0:45, the stone pickaxe at 1:08, the furnace at 1:50, food at 3:31, torches at 4:13, the bed at 4:42 and the iron pickaxe at 5:38. Armour and shield came at 15:09 (14 LLM calls: the iron was a few ores here and a few there, and down a mine at y 32 it had no crafting table and no planks for one, so it climbed out for wood), and the water bucket at 16:12. Filling it, the bot dug down into a flooded cave and dropped into it through its own shaft, one block wide, to y 56. From then on each try at the iron sword dived for the same iron ore 18 blocks further down (chosen 216 times), and the surface reflex hauled it back up the shaft for air 217 times in 25 minutes, handing back at 5 or 6 air (213 times) with no dry ground within 12 blocks: no death and no progress, until the run was stopped at 41:53 (fixed: the reflex climbs out of a flooded shaft, see the `surface` row; four stops in a row for air on one subgoal bring on a rethink; and a way down to ore that ends under water short of air leaves that ore be, as a dive cut short does, though no run has met that case since). Its pictures reverse at 23 of 5566 frame pairs (0.4%), all 23 in the first 16 minutes (about 1.1% of those); in the shaft the camera hardly moved |
| 58 | 13/25, 0 deaths, 78 turns, 74 LLM calls, stopped by hand after 48 minutes, going up and down a mine for wood (see the last column); video kept, not uploaded | Wood at 0:26, the stone pickaxe at 0:50, the furnace at 1:39, food at 3:03, torches at 3:49, the bed at 4:57, the iron pickaxe at 5:52, armour and shield at 11:53 (8 LLM calls) and the water bucket at 12:42. Its iron pickaxe wore out climbing out of a mine at 17:35, and it made a stone one and a new iron one by 19:54. The bow came at 21:42, after it killed 5 spiders in a wood as night fell, and 17 arrows by 25:37; with no chickens in sight for the feathers it set the bow aside at 28:14, after 17 turns. The diamond pickaxe came at 30:57 (5 LLM calls). At the obsidian step, at y -13, a call for the leggings ran out of time 3 steps from its crafting table, which it then took for out of reach, with no planks for a new one. It climbed 75 blocks for wood and, up at the trees, went straight back down for lava, to y -41; at y -35 it set off for a log 117 blocks off, was buried in gravel on the way (5 s over one block, 20 health to 10), and from 35:08 to the stop it climbed up and dug down again three times with no wood cut (fixed: a time-out on the way to the table counts as on the way; up from a mine for wood it cuts some before going down; no walk to a log out of sight from under rock; out of gravel sideways when digging it off is slow; see the leggings paragraph under Curriculum and the `unbury` row). Its pictures turn one way and straight back at 161 of 6326 pairs (2.5%), 85 of them with the camera on its trail in the wood, 75 of those between 20 and 28 minutes in (fixed: the view turns slowly near the middle, see the camera notes) |
| 59 | 18/25, 1 death, 378 turns, 356 LLM calls, stopped by hand after 55 minutes, on a pillar of its own over the Nether's lava sea (see the last column); video kept, not uploaded | Wood at 0:32. At 2:44, with no weapon yet, it dropped into a cave, ran on the spot nine times under two skeletons (20 health to 4) and was blown up by a creeper (fixed: it digs in when a run gets nowhere under arrows, see the `hide` row). The stone pickaxe came at 4:38, the furnace at 5:14, food at 6:07, torches at 6:50, the bed at 7:41, the iron pickaxe at 8:58, armour and shield at 13:54 (7 LLM calls) and the water bucket at 16:06. The bow came at 22:39, at night, after flint from gravel and feathers from chickens, and 33 arrows by 25:23 (11 LLM calls); the diamond pickaxe at 29:31 (7 LLM calls). For the leggings and boots it waited by one furnace for 11 iron ingots, from 29:32 to 34:43, the fuel running out once (fixed: a big batch goes into two or three furnaces at once, see the smelting notes under Base skills). Obsidian came at 41:38 (12 LLM calls: 41 blocks down to lava, then 1 to 4 casts a call), the portal at 42:17, the gold helmet at 43:53, and it was in the Nether at 44:04. Its search went about 1,000 blocks south, walled in on a perch for a ghast from 45:53 to 46:47. At 51:22, at the end of its bridge over the lava sea with its last 11 netherrack, it set off to restock from rock up in the cavern, and the pathfinder spent the 11 on a pillar 11 blocks high towards it. On top, one block wide with no blocks (16 gravel and 15 soul soil, which it does not bridge with), every search leg and every explore failed at once: 282 turns from 51:33 to the stop at 55:15 (fixed: no blocks put down on the walk to rock, and down its own pillar first; see `findFortress`). Its pictures turn one way and straight back at 223 of 7177 pairs (3.1%), 106 of them from 19:42 to 25:21, fighting at night in a wood with the camera on its trail under the leaves |
| 60 | 17/25, 1 death, 151 turns, 129 LLM calls, stopped by hand after 105 minutes, back in the Overworld rebuilding after its death in the Nether (see the last column); video kept, not uploaded | Wood at 0:58, the stone pickaxe at 1:26, a weapon at 1:36, the furnace at 1:54, food at 2:57 (4 LLM calls), torches at 3:40, the bed at 5:02, the iron pickaxe at 6:28, armour and shield at 12:04 (11 LLM calls) and the water bucket at 13:04. The bow took 20 turns from 13:05 to 25:32 (no chickens in sight, spiders and zombies, 6 of 8 flint and no string) and was set aside. The diamond pickaxe came at 30:07 (7 LLM calls), obsidian at 39:41 (11 LLM calls), the portal at 40:37, the gold helmet at 42:20, and it was in the Nether at 42:40. It found a fortress at 51:07 and walled in beside a blaze spawner at 55:26 with a sword and no bow; the reflexes hit the blazes that came to its walls through a window and dashed out four times for rods, one picked up at 58:10. At 62:41, out of food at 9 health with the portal about 360 blocks off, it set off back to eat, and the walk dug out of its walls among 7 blazes (fixed: a walk from walls with a crowd round them tunnels off or boxes its way, see `travelTo`). From 64:48 it went on at 2 to 6 health with nothing to eat, walling in for blazes and ghasts; its iron pickaxe went at 68:45 and its diamond pickaxe at 77:30, digging the way back, and at 77:48 three piglin brutes killed it in a bastion's blackstone about 10 blocks across and 35 up from the portal, with its 2 rods, its armour and its sword (fixed: in the Nether it now stocks 60 food points, and goes back for food at 16 when 64 blocks or more from the portal). Back in the Overworld with nothing, it had a stone pickaxe and sword at 78:51; at night a skeleton stopped it digging in twice (0.7 minutes each), and it dug in at 92:10. Its pictures turn one way and straight back at 461 of 13163 pairs (3.5%), 62 of them from 17:15 to 20:15, going up a wooded hillside by day after chickens with the camera on its trail under the leaves: the way behind it was too low for the camera, which went under the bot to its far side looking up at the sky (fixed: raised on a slope, and round the bot, see the camera notes) |
| 61 | 15/25, 0 deaths, 516 turns, 500 LLM calls, stopped by hand after 61 minutes, going round on a portal frame it had built but not lit (see the last column); video kept, not uploaded | Wood at 0:35, the stone pickaxe at 1:00, a weapon at 1:10, the furnace at 1:30, food at 2:31 (4 LLM calls), torches at 3:14, the iron pickaxe at 5:10, armour and shield at 9:12 (8 LLM calls) and the water bucket at 11:32. Short of planks for a bed at y 50, its log searches at 16:44, 18:22 and 19:20 went for logs in a cave about 10 blocks under it and found no way there (fixed: logs in a cave under the bot with no way down are left be after one try, see `mineBlock`). The bed came at 29:15 (10 LLM calls), the bow at 33:40 (21 LLM calls), the diamond pickaxe at 35:18 and obsidian at 54:18 (29 LLM calls, with lava out of sight or out of reach and bucket walks timing out). At 55:31 it put up the ten obsidian of the portal frame, then the lighting step failed with "Invalid item object in equip" while it still carried a flint and steel, and each of the 296 turns after that failed with "A portal frame needs 10 obsidian (have 0)" until it was stopped at 60:40 (fixed: a frame standing within 12 blocks is lit before any obsidian is counted, and the flint and steel is looked for in the off hand and on the cursor too, see `buildNetherPortal`). Its pictures turn one way and straight back at 134 of 7824 pairs (1.7%), spread through the run with no more than 9 in any minute, 105 of them with the camera at a spot under a roof |
| 62 | 18/25, 3 deaths, 213 turns, 181 LLM calls, stopped by hand after 115 minutes, going back for its things after a fall in the Overworld (see the last column); video kept, not uploaded | Wood at 0:40, the stone pickaxe at 1:26, a weapon at 1:38, the furnace at 2:09, food at 3:48 (6 LLM calls), torches at 4:30, the bed at 5:46, the iron pickaxe at 7:07, armour and shield at 26:11 (10 LLM calls, with its pickaxes worn out on the way), the water bucket at 31:22, the bow at 36:28, the diamond pickaxe at 39:16, obsidian at 49:09 and the portal at 50:50; the flint and steel it crafted at 50:38 did not go into its full bag, and the next call lit the frame. The gold helmet came at 1:02:42 and it went through at 1:04:46. In the Nether its bag filled with nether wart blocks, which it threw out 9 times from 1:05:43 on and picked back up (fixed: wart blocks are kept to build with, and junk on a perch goes over the edge, see the drop junk row). It fell 4 and then 6 blocks off a perch at 1:14:12, came to a fortress's spawners and had 3 blaze rods at 1:18:06 and 4 by 1:26. At 1:26:38, nearly out of food 79 blocks from its portal, it went back: 24 blocks short of the portal across a 10-block drop, the walk failed and the blind step into the portal walked it off the edge; it fell 10 and then 20 blocks into lava and died at 1:26:53 with the 4 rods. It made stone tools again, came back through at about 1:34 with 3 raw beef and was sent back for food from 1:35:15 on; at 1:44:14 the same blind step, 22 blocks from the portal, dropped it 28 blocks into lava (both fixed: no blind step into a portal from more than a block and a half off its doorway, and a portal across a drop is bridged over to first, see `enterPortal`; and with less than 32 food points for the Nether it goes for food first, see the Nether food paragraph). Back in the Overworld with nothing, at 1:49:24 it fell 27 blocks on its way down to a furnace with its iron in it: it jumped down a step of its own staircase, with a shaft it had dug earlier just past the step, and went on over the step and down the shaft (fixed: see the step-shaft check), and it was going back for its things when it was stopped at 1:54:54. Its pictures turn one way and straight back at 546 of 14374 pairs (3.8%), with no more than 20 in any minute, 388 of them with the camera under a roof and 195 in the Nether, where it spent about 28% of the run; the worst minute, at 1:19, is a tunnel in the Nether, with the camera going between the bot's eyes and spots 1 to 4 blocks behind it |
| 63 | 14/25, 1 death, 704 turns, 688 LLM calls, stopped by hand after 76 minutes, every turn failing at once after its death (see the last column); video kept, not uploaded | Wood at 0:28, the stone pickaxe at 0:52, a weapon at 1:03, the furnace at 1:31, food at 2:49 (4 LLM calls), torches at 3:33 and the iron pickaxe at 5:49. The bed, set aside at 4:38 with no sheep found, came at 18:20 once sheep were in sight; armour and shield at 20:54 (16 LLM calls), the water bucket at 26:27 (11 LLM calls), the bow at 36:08 (14 LLM calls) and the diamond pickaxe at 39:09. At 48:11, casting obsidian at a lava lake at y −55, it filled its bucket from a source at the lake's edge, took the cell it had just emptied for its stand, dropped into it as the lake ran back in, and died there with its diamond and iron pickaxes, iron sword, bow, armour, shield, water bucket and bed (fixed: see the `makeObsidian(n)` row and the lava-mould check). It made stone tools, a shield, an iron sword and iron armour again by 64:57; from 68:21 every turn failed at once, 436 of them obsidian turns ("Obsidian can only be mined with a diamond pickaxe"), until it was stopped at 76:35 (fixed: the diamond pickaxe is made again first, see Starting over after a death). Its pictures turn one way and straight back at 266 of 9727 pairs (2.7%), with no more than 23 in any minute, 136 of them with the camera on the bot's trail through a wood and 91 under a roof |
| 64 | 18/25, 0 deaths, 165 turns, 147 LLM calls, stopped by hand after 87 minutes, under its Nether portal with lava between (see the last column); video kept, not uploaded | Wood at 0:28, the stone pickaxe at 0:57, a weapon at 1:08, the furnace at 1:34, food at 2:41 (5 LLM calls), torches at 3:48, the bed at 4:45 and the iron pickaxe at 6:15; armour and shield at 12:08 (12 LLM calls), the water bucket at 14:28, the diamond pickaxe at 36:06 (7 LLM calls), obsidian at 46:06 (12 LLM calls), the portal at 46:31, the gold helmet at 50:42, into the Nether at 55:40 and the blaze rods at 66:51 (5 LLM calls). The bow was set aside at 32:41 after 23 turns with no chickens or spiders found. Out of food in the Nether at 65:03, it set off back for its portal at 67:48; six calls to `travelTo` from the shore of the lava sea at y 32 and 33 stopped at once, 0 blocks each, at lava in the floor ahead (fixed: see `travelTo`). It then went 138 blocks back towards its portal in two calls, under the lava sea, and came out at y 20 in the rock under it, 1 block across and 13 under the portal, which stands on a soul-soil shore over the lava. From 75:42 every try to get into the portal failed ("did not get to it") and every ender pearl turn stopped at once at 9 health, until it was stopped at 86:42. Its pictures turn one way and straight back at 363 of 10951 pairs (3.3%), with no more than 18 in any minute, 126 of them with the camera in a wood's canopy and 194 under a roof |
| 65 | 17/25, 0 deaths, 111 turns, 92 LLM calls, stopped by hand after 73 minutes, at a nether fortress with no blaze rods (see the last column); video kept, not uploaded | Wood at 0:52, the stone pickaxe at 1:24, a weapon at 1:49, the furnace at 2:16, food at 4:03 (5 LLM calls), torches at 4:33, the bed at 5:06 and the iron pickaxe at 8:56 (6 LLM calls); armour and shield at 13:06 (6 LLM calls), the water bucket at 22:07 (15 LLM calls), the diamond pickaxe at 31:03 (5 LLM calls), obsidian at 37:53 (10 LLM calls), the portal at 39:04, the gold helmet at 42:22 (4 LLM calls) and into the Nether at 42:39, with no death on the way. The bow was set aside at 27:56 after 8 turns with no chickens or spiders found, and at nightfall the bot slept at y -55 (34:51) rather than go up for spiders, so it went through with no bow (fixed: see the deep-mine night climb). A fortress was in sight at 43:34, 106 blocks off. It went in with 124 blocks to build with and had 152 at 45:25, by the fortress over a 32-block drop; by 56:54 it had none: one leg toward a spawner bridged 37 blocks, and the perch reflex put up walls 10 times from 45:57 to 70:20, 7 to 14 blocks a time, against blazes 21 to 32 blocks off (and once a ghast 61 off), five of the times at full health and four more at 17 or over. From then on every leg toward the fortress's floors and the spawner (108 blocks off) stopped at "a gap ahead", with 3,494 nether bricks and 42 netherrack within 16 blocks and only netherrack, basalt or blackstone counted as rock to dig (fixed: see `restockFiller` in the `travelTo` row). It killed no blaze in its 30 minutes there, burned down to 6 health by 71:09 and walled in, and at 73:12, nearly out of food, set off back for its portal 126 blocks off; it was stopped at 73:23. Its pictures turn one way and straight back at 222 of 9351 pairs (2.4%), with no more than 26 in any minute, 104 of them with the camera in a wood's canopy and 78 under a roof |
| 66 | 19/25, 0 deaths, 131 turns, 111 LLM calls, stopped by hand after 88 minutes, in a hole under a blaze spawner with 10 blaze rods and no food (see the last column); video kept, not uploaded | Wood at 0:40, the stone pickaxe at 1:08, a weapon at 1:19, the furnace at 1:43, food at 3:12 (3 LLM calls), torches at 3:52, the bed at 7:12 (6 LLM calls), the iron pickaxe at 8:36, armour and shield at 11:46 (4 LLM calls) and the water bucket at 12:29. The bow came at 24:05 (15 LLM calls), the diamond pickaxe at 27:27 (6 LLM calls), obsidian at 38:17 (14 LLM calls), the portal at 38:41 and the gold helmet at 43:52 (6 LLM calls), and it was in the Nether at 46:36, with no death on the way. A fortress was in sight at 52:45, 125 blocks off. Walled in by the reflexes beside its first spawner at 54:15, it boxed a way out 23 steps from 6 blazes at 55:43 (the covered way from walls), went on to a second spawner, and from 60:08 kept its walls there as a camp with no bow: the reflexes hit the blazes that came within reach through a window and dashed out for the rods, and it had the blaze rods at 66:31 and 10 rods in all, eating 19 times in the Nether. Out of food then, it set off back for its portal 590 blocks west; the walk led past the first spawner, where it walled in at 9 health at 68:01 and dug in 3 deep at 68:35, into a block of nether bricks under that spawner at the end of a fortress bridge, open air all round. From 69:20 every turn, 25 of them, stayed in that hole ("no rock to tunnel off through") with 5 to 11 blazes and wither skeletons about and 67 netherrack and 62 cobbled deepslate in its bag, as the covered way was tried from walls only (fixed: see the covered way in the `killBlazes(n)` row); it was stopped at 88:01. Its pictures turn one way and straight back at 211 of 11108 pairs (1.9%), with no more than 17 in any minute, 111 of them with the camera in a wood's canopy and 92 under a roof |
| 67 | 17/25, 0 deaths, 129 turns, 107 LLM calls, stopped by hand after 80 minutes, walking between its Nether portal and a search for a new fortress, with no blaze rods (see the last column); video kept, not uploaded | Wood at 0:24, the stone pickaxe at 0:47, a weapon at 0:59, the furnace at 1:27, food at 4:10 (8 LLM calls), torches at 4:24, the bed at 5:15, the iron pickaxe at 6:21, armour and shield at 12:09 (6 LLM calls) and the water bucket at 16:38 (14 LLM calls). In snow country, the bow and arrows were met at 16:50 with 32 snowballs dug from snow blocks, so the bow still wanted string: at nightfall it climbed out of its mine for spiders three times (from 20:18, 33:27 and 46:56), and each climb stopped at y 64 inside a mountain, where it slept (fixed: the climb goes on to the open sky, see the bow paragraph under Curriculum). The diamond pickaxe came at 24:51 (12 LLM calls), obsidian at 42:02 (21 LLM calls, with a night between) and the portal at 43:06; the gold helmet was set aside at 48:34 with no gold ore near, and with iron leggings and boots made at 50:23 it was in the Nether at 53:01, carrying 42 food points, with no death on the way. A fortress was in sight at 56:22, 126 blocks off, and the diamond pickaxe worn out on the way was remade from diamonds it carried at 57:24. By the first spawner at 57:51 the perch reflex walled it in against a blaze 32 blocks off; it boxed a way out 12 steps from 4 blazes and a wither skeleton at 58:51, ran from a wither skeleton and 3 blazes at 59:30, and from 60:17 was walled in four more times on one-wide perches, against blazes 22 to 32 blocks off and ghasts 15 to 57 off: about 7 of its 10 minutes at the fortress were spent in walls, and it killed no blaze. At 67:44, down to 12 food points 246 blocks from its portal, it set off back for food; at 69:32, 61 blocks from the portal, it turned round for the blaze rods and searched for a new fortress there, 250 blocks south of the one it had found, set off back again at 73:34, and turned round in the same way at 75:22, 77:10 and 79:08, each time once within 64 blocks of the portal (both fixed: see the Nether food paragraph). It was stopped at 80:06. Its pictures turn one way and straight back at 207 of 10156 pairs (2.0%), with no more than 19 in any minute, 135 of them with the camera under a roof and 10 in a wood's canopy |
| 68 | 18/25, 0 deaths, 171 turns, 157 LLM calls, stopped by hand after 63 minutes, out of blocks on its own bridge over the Nether's lava sea (see the last column); video kept, not uploaded | Wood at 0:42, the stone pickaxe at 1:08, a weapon at 1:18, the furnace at 1:51, food at 4:00 (10 LLM calls), torches at 5:00, the iron pickaxe at 10:06 and armour and shield at 12:57 (3 LLM calls). The bed was set aside at 8:30 with no sheep found and made at 23:10. The water bucket took until 23:00 (13 LLM calls): four walks to water failed between 13:55 and 21:56, each taking longer than its 15 seconds, and in between it fell 10 and 14 blocks (15:35 and 16:11), the second time down to 5 health with two creepers and a spider by it, and ran clear of them. The bow and arrows came at 31:12 (11 LLM calls), after a fight at nightfall (30:11 to 31:06) in which it killed 4 spiders, a skeleton and 2 zombies; the diamond pickaxe at 34:48 (7 LLM calls). Digging down to lava at y -53 for obsidian it was buried in gravel 8 times in 92 seconds (39:15 to 40:46; fixed: tunnels wait for falling gravel to land, see the `tunnel(direction, length)` row); obsidian came at 44:55 (11 LLM calls), the portal at 45:37 and the gold helmet at 47:26, and it was in the Nether at 47:45 with 83 cobbled deepslate, 35 cobblestone and 16 gravel to bridge with, and no death on the way. Its search for a fortress went 341 blocks east in three calls, bridging over the lava sea, to the end of its bridge at 50:31 by a lavafall; out of blocks there, its walk back to rock went 29 blocks along its bridges and dug none. From 51:22 its way back to rock went round a corner of its own bridge a block off the lavafall, corner to corner, where the pathfinder would not step, and nearly every call walked 8 or 9 blocks towards it, dug nothing and stopped: 73 calls in 12 minutes, until it was stopped at 63:03 (fixed: the walk back to rock goes on by hand, sneaking, where the pathfinder will not step, see the `findFortress(direction)` row). Its pictures turn one way and straight back at 263 of 8112 pairs (3.2%), with no more than 15 in any minute, 137 of them with the camera under a roof and 31 in a wood's canopy |
| 69 | 18/25, 0 deaths, 294 turns, 265 LLM calls, ended after 146 minutes when its server was stopped by mistake (a test script's clean-up on the same machine stopped it), searching a nether fortress for a spawner with 3 blaze rods (see the last column); video kept, not uploaded | Wood at 0:55, the stone pickaxe at 1:19, a weapon at 1:37, the furnace at 2:08, food at 3:04 (5 LLM calls), torches at 3:48, the bed at 5:31 (5 LLM calls), the iron pickaxe at 6:44, armour and shield at 11:49 (7 LLM calls) and the water bucket at 13:21. It had 32 arrows by 17:47 and waited for spiders for string; at nightfall two skeletons and a spider took it down to 2 health (23:59), it dug in and ate, came out at 15 and killed all three, and the bow came at 26:08 (20 LLM calls). The diamond pickaxe came at 28:06 (4 LLM calls), obsidian at 37:12 (11 LLM calls), the portal at 39:14 and the gold helmet at 41:15, and it was in the Nether at 41:40, with no death on the way. A fortress was in sight at 42:35, 95 blocks off. Walled in by the reflexes at its first spawner, it boxed a way out 18 steps from 4 blazes at 44:56; at a second it dashed out of the walls for a blaze rod at 51:16, back in at 11 health and down to 6 just after, and had 2 rods when it tunnelled off from 6 blazes at 53:35. At a third, from 55:24 to 63:33, each of 10 turns fought blazes 3 to 6 blocks off for 20 s at a time and hit none: they hovered a block over it, just out of a sword's reach, and a brick wall with fences stood between it and the spawner, so it held its arrows (changed since: a blaze missed twice is left unless it is within 3 blocks, and two such fights send it in to wall up beside the spawner). It shot a blaze 21 blocks off for its third rod at 64:09 and set off back for food at 66:34. Its diamond pickaxe wore out on netherrack at 70:23 with a log and a stick for wood (it now takes 24 planks' worth through). At 73:08, 17 blocks over its portal, its walk in found no way down, and the failed turn turned the planner back to the blaze rods; it went through at 98:58 (fixed: it builds down beside the doorway, and a failed turn back for food is tried once more). It came out at y -60 and looked for animals in the rock for three turns (it now climbs up first); on the grass it killed 78 animals in 14 minutes with a full bag and picked up meat from 3 of them (fixed: junk goes out first, then it walks over the meat), smelted 12 pieces in all, slept twice, and was back in the Nether at 110:01. Back at its first spawner at 114:10, on a one-wide pillar of its own 17 blocks up, the reflexes walled it in four times and killed 2 blazes through windows; from 119:04 to 121:02 every walk from the foot of the pillar to beside the spawner failed, 8 of them, and at 121:18 it left 7 blazes there (fixed: a walk from a perch over its goal drops down, see recording 69's pillar under Base skills). It was searching the fortress for another spawner, killing two wither skeletons on the way, when its server was stopped at 145:44. Its pictures turn one way and straight back at 596 of 18033 pairs (3.3%), with no more than 22 in any minute (the worst at 19 to 23 minutes, at nightfall while it waited for spiders), 304 of them with the camera under a roof and 242 in a wood's canopy |
| 70 | 19/25, 2 deaths, 203 turns, 167 LLM calls, ended after 120 minutes when the program stopped on an error (a pathfinder hook read a block in a chunk not yet loaded), just through its portal into the Nether for ender pearls, with 7 blaze rods collected and lost on the way (see the last column); video kept, not uploaded | Wood at 1:47, the stone pickaxe at 2:27, a weapon at 2:53, the furnace at 4:02, food at 4:55 (3 LLM calls), torches at 5:39, the bed at 8:39 (3 LLM calls), the iron pickaxe at 10:02 (3 LLM calls) and armour and shield at 16:47 (10 LLM calls). At 19:49, in a cave at y 33 with 3 cooked beef and 5 cooked mutton in the bag, it was at 9.6 health with food too low to heal when the fight reflex walked to a skeleton 12 blocks off, two zombies came round a corner, and its flee at 8 health found no way clear; a zombie killed it (fixed: the reflexes eat in a lull mid-fight at low health; old 0 of 3, new 7 of 7). It made its tools again from nothing, the iron pickaxe at 27:00, broke a zombie spawner at 27:31, and the water bucket came at 33:31 (10 LLM calls) and an iron sword at 37:29. It made a bow at 45:19 from spiders' string and had 31 of 32 arrows by 50:08, with no chicken in sight for the last feather; the bow was set aside at 52:35 after 23 turns. Between bow turns it hunted pigs, a chicken and a cow and cooked them for the Nether. The diamond pickaxe came at 55:06 (5 LLM calls) and leggings and boots at 58:28. With no lava within 64 blocks at y −3, it dug down to y −54 at 60:02 and tunnelled 96 blocks north to a lava pool: obsidian at 66:54 (18 LLM calls; the bow counted as met at 66:00), the portal, built there at y −54, at 67:23, and the gold helmet at 71:36 (5 LLM calls); it was in the Nether at 73:32. A fortress's blaze spawner was 39 blocks from its portal. Driven off it by 7 blazes (dug in at 12 health at 75:09, tunnelled away at 75:58), at a second spawner 67 blocks off it shot its first rod at 76:54, and the reflexes walled it in beside that spawner at 77:16; from those walls it shot and struck blazes through windows, dashed out five times for rods lying close, and had its 7th rod at 84:25 (5 LLM calls), 11 minutes after going in. Healing between window fights ate its food: 8 cooked pieces and a carrot in 6 minutes, then rotten flesh. Out of food at 83:48, it tunnelled away from 9 blazes, burned down to 2 health in a hole, and went back through its portal at 87:09. At y −54 by night, at 2.3 health with nothing to eat, its climb up for food stopped at y 30 in a pocket with a flooded cave a block over its head ("water every way"); the next turn's walk dug a block under the cave's water, and it swam up into the cave, found no air within 16 blocks and drowned at 91:07 with the 7 rods, its diamond pickaxe and all its armour, which sank under the rock out of reach (fixed: no walk digs with a flooded cave's water over it, and swims under rock cost more; the aquifer check let water into the pocket 4 times of 4 on the old code and kept it dry 6 of 6 on the new). It made its tools again, killed a cow, remade the iron chestplate and shield in four turns, and took up the ender pearls by day at 99:05, at y 48 with 3 raw beef: it walked some 370 blocks toward its portal, wore out its stone pickaxe, and 38 blocks above the portal, by night, the food milestone sent it back up to the surface (106:01 to 108:07); there it cooked a beef, killed no enderman, hunted spiders for string in the dark, fled creepers down to 13 health and killed two cows, then walked back down and went through at 120:11 (changed since: the pearls' trip gets food first, as the blaze rods' does). In the Nether 18 s later, making for a warped forest 78 blocks off, a pathfinder step hook read the position of a block in a chunk not yet loaded, and the program stopped at 120:29 (fixed: such blocks are skipped, a hook that throws only rules out its move, and an error that nothing catches is logged and the run goes on). Its pictures turn one way and straight back at 527 of 14665 pairs (3.6%), with no more than 32 in any minute (the worst in the 102nd minute of pictures, on the walk to its portal for the pearls through a wood), 304 of them with the camera in a wood's canopy and 183 under a roof |
| 71 | 18/25, 3 deaths, 229 turns, 197 LLM calls, ended after 168 minutes when the machine it ran on restarted, at night on the surface hunting spiders for string for a new bow, with no blaze rod picked up (see the last column); video kept, not uploaded | Wood at 0:37, the stone pickaxe at 0:57, a weapon at 1:10, the furnace at 1:39, food at 3:12 (6 LLM calls), torches at 3:54, the bed at 4:04 (2 LLM calls), the iron pickaxe at 4:51 and armour and shield at 11:51 (14 LLM calls). The water bucket came at 13:57 (4 LLM calls). It made its arrows from gravel's flint and four chickens' feathers, 32 by 17:42, looked for spiders by day from 18:03 to 20:03 with none in sight, killed 2 skeletons and a spider at 20:54, and the bow came at 21:24 (12 LLM calls). It dug straight down from y 84 to y 23 at 22:42, mined 3 diamonds, and had the diamond pickaxe at 24:51 (7 LLM calls) and iron leggings and boots by 28:35. It tunnelled to a lava pool at y −55, slept in its bed down there at 32:50, cast obsidian beside the pool (35:18, 12 LLM calls), built and lit its portal there at 36:30 (3 LLM calls), made the gold helmet at 38:11 (2 LLM calls) and was in the Nether at 38:25. The nearest blaze spawner was 86 blocks from its portal. Driven off it by 6 blazes (dug in at 12 health at 40:15, tunnelled 24 blocks away at 41:14), it made for a second spawner 55 blocks off, where the reflexes walled it in at 42:31 on a perch one block wide over a 32-block drop; it boxed a covered way out of those walls from 8 blazes at 44:29, was walled in again, and from windows in its walls killed 2 blazes at 44:53, 3 at 46:02 and 1 at 46:30. No rod was ever picked up: the one rod the log shows lying about, 16 blocks off, it ran for at 46:47, and perch walls stopped the run. With 8 or 9 blazes about it stayed in its walls (49:17, 50:05), came out at 50:10, ran from 4 blazes, and was walled in on the perch three times more, two minutes each (50:34 to 54:53), its turns now sending it back for food. In the last of those walls a cell at head height opened to the blazes; mend-box filled it twice, and then, with no block left that stays where it is put and 16 gravel in the bag, it "mended 0 of 1" (later "0 of 4") every 5 s, on fire again and again, and burned to death at 56:37 with everything it had made: the diamond and iron pickaxes, the iron sword, the bow, all its armour and the shield (fixed: with no block that stays put, gravel or sand goes in a cell that has a block under it; wall-in-gravel-gap old 0 of 1, new 2 of 2). It made a stone pickaxe and sword again, walked some 470 blocks back and down to its portal in thirteen `travelTo` turns (59:24 to 71:33; two pickaxes wore out on the way, and it kept away from a skeleton spawner by climbing from y −18 to y 61), went through at 72:19, waited out a far ghast in perch walls, and was at its death spot at 77:38, where it picked up its iron boots, water bucket and golden helmet, a stone pickaxe and 2 sticks; nothing else it had lost was picked up. Back for food, it was 28 blocks from its portal by 80:23 and could not get into it in three turns, each ending "no time left" (81:18 to 83:06); then a blaze rods turn took it to the near spawner at 84:10 with no bow. It was walled in beside it, the walls came down at 84:24 with a blaze 2.2 blocks off, it was burned to 9 health and dug in at 4, and at 2 health with nothing to eat its next turn's walk set off up out of the hole among 3 blazes; a blaze killed it at 85:13, with the helmet, boots and water bucket again (fixed: from the reflexes' hole or walls at 10 health or less, one blaze or wither skeleton about is enough to leave under cover first, and `travelTo`'s legs go through the rock at 8 health or less with one within 48 blocks; slip-away-travel-low old 0 of 2, new 3 of 3). It spent the night in a hole near its spawn (85:20 to 92:26), came out with no weapon to a skeleton and creepers and ran from creepers 17 times in 88 s (fixed: a creeper it ran from in the last 3 minutes is run from until 22 blocks off in its sight, or 16 out of it, past the 16 a creeper follows to; creeper-chase old 0 of 2, 11 runs in 60 s both times, new 3 of 3, 2, 2 and 3 runs), made a stone pickaxe and sword again by 96:00, walked back down to its portal (96:51 to 103:46) and was in the Nether at 103:59 at 17 health with nothing to eat. Its walks back to its things ended at the tip of a spit of land in the lava sea, on a magma block, and the hot-floor reflex burned it off it three turns running, down to 5 health; a piglin, which the reflexes took as neutral though its gold helmet was gone, killed it there at 106:24 (fixed: the bot crouches on magma while a walk searches, as a player waits there, magma-tip old 0 of 2, new 3 of 3; it can pillar up from magma; the gear walk's Nether legs over 12 blocks go by `travelTo`; and piglins are hostile unless the bot wears gold, with one piglin at low health enough to send it into cover, piglin-low old 1 of 2 died, new 3 of 3 never hit). After another night in a hole (106:30 to 112:47) it made its tools again and walked back toward its portal; on the way zombies, then 2 skeletons and a creeper, took it to 2 health (117:12 to 118:33), with rotten flesh to eat. It dug in, came out at 120:11 to a skeleton and a creeper that went off beside it (6 health), dug in again at 4 health, climbed out at 126:08 into the night and dug in once more (126:17 to 132:36). In the morning it hunted, eating raw mutton and pork back up to 17 health while it ran from creepers, walked down to its portal and went through at 138:34, killed a piglin, stepped off the same magma once (138:57, 12 health to 11), and picked up nearly all it had lost at its third death (111 cobblestone, 28 clay, 7 gravel, 2 arrows, a stone and a wooden pickaxe among it) by 139:05. Short of food, it went straight back to the Overworld at 139:19 and climbed from y −55 to y 86 in four turns (140:14 to 143:27). There the eat reflex threw an error, "Cannot read properties of null (reading 'name')", at 143:37 (fixed: no bite when the hand is empty by then; a unit test, not tried on a test server). After a night in a hole (143:52 to 152:37) it cooked chicken and mutton, smelted iron, and remade an iron chestplate at 158:34. Then three turns, from 160:54 to 163:46, each stood still for 20 s per log, "pathfinder: no plan yet; standing, had not moved": an earlier collect was still waiting on a drop it could not pick up, and every later collect waited for it to finish (fixed: mineBlock drops a collect left waiting like that; stale-collect old 0 of 2, new 3 of 3). It had logs again at 164:14, a shield at 164:39 and a stone pickaxe at 164:44, and its blaze rods turns went to string for a bow: by night it fought skeletons, zombies and spiders and ran from creepers until 168:35, when the machine restarted. Its pictures turn one way and straight back at 611 of 20446 pairs (3.0%), with no more than 27 in any minute (the worst in the 117th minute of pictures, on a `travelTo` walk back toward its portal), 292 of them with the camera in a wood's canopy and 233 under a roof |
| 72 | 18/25, 2 deaths, 387 turns, 319 LLM calls, stopped at the 4-hour limit set for the run, after 239 minutes, cutting wood on the surface for its next trip to the Nether, with no blaze rods (it had 6 and lost them at its first death) (see the last column); video kept, not uploaded | Wood at 0:57, the stone pickaxe at 1:27, a weapon at 1:39, the furnace at 2:04, food at 3:39 (6 LLM calls), torches at 4:29 (2 LLM calls), the bed at 5:05, the iron pickaxe at 6:54 (5 LLM calls), armour and shield at 11:09 (7 LLM calls) and the water bucket at 14:37 (6 LLM calls). It made arrows from gravel's flint and chickens' feathers; five of those turns, from 18:02 to 21:18, were cut short by the low-air reflex 5 or 6 blocks of swimming from air, it slept in its bed at 23:07, and with 20 of the 32 arrows wanted by 25:37 and no more chickens in sight it set the bow and arrows aside at 27:52 after 15 turns. It dug straight down from y 65 to y 1, mined 3 diamonds and had the diamond pickaxe at 30:13 (4 LLM calls) and iron leggings and boots by 36:51. It dug on down to y −44 at 38:47, cast obsidian at a lava pool at y −55 (40:13 to 45:49, 18 LLM calls; it slept there at 45:09 and its bed broke without dropping), built and lit its portal there at 46:17 (2 LLM calls), made the gold helmet at 49:09 (4 LLM calls) and was in the Nether at 49:22. A fortress was in sight at 51:15, 101 blocks off. At its first spawner it shot a blaze dead at 53:00 for its first rod, was walled in, dashed out of its walls for a rod at 53:55 and killed 2 blazes from a window (7 shots, to 54:52), and its arrows were gone. Driven off by 20 and then 27 blazes round its holes (55:41, 57:11), it kept its walls by the spawner as a camp with 3 rods at 57:51 and boxed a covered way 22 steps out from 40 blazes at 65:41; at a second spawner 19 blocks off, walled in beside it with no arrows, it struck at blazes with the sword through windows in its walls (74:41 to 80:53, 2 killed) and dashed out for 2 rods at 77:22 and 77:29. Its search of the fortress for more (83:30 to 101:04) wore out its iron pickaxe and then its diamond one (83:50, 87:52), and a blaze it killed at 101:57 gave it a sixth rod. Short of food, it set off back to its portal (103:22), killed a hoglin for pork on the way and turned back for the spawner at 106:40; walled in 8 blocks from it, it crafted a pickaxe in its walls, lost them with the hole, and on a walk to wall in beside the spawner stood 10 s in the blazes' fire, from 20 health to 12, and was walled in by the reflexes at 9 at 108:14 (fixed: a camp walk stuck under fire stops and the bot walls in there; ledge old 1 of 3, new 3 of 3). It boxed a covered way out at 109:44, walked back to its portal and went through at 115:40, climbed from y −53 to y 34 in two turns, hunted, and had the bow and arrows at 127:15 (35 arrows; 23 LLM calls in all, set aside earlier). Its portal was under the sea: from 129:51 its walks back down to it went out over the water and for 17 minutes got no closer, the low-air reflex pulling it up again and again, until it drifted ashore 26 blocks from the portal (fixed: `travelTo` goes ashore first; sea-portal old 0 of 2, new 3 of 3); it went through at 151:50. It walked 178 blocks back to the fortress, making stone pickaxes twice on the way, and from 158:37 was walled in on bridges one wide by the first spawner. In walls 8 blocks from it, at full health with a bow and 25 arrows, it waited out 11 turns (161:14 to 174:28, 48 s each but the first) while 3 blazes about became 15, and opened no window: a skeleton, a hoglin and a wither skeleton 10 to 14 blocks off held it shut (fixed: only a walker within 10 blocks keeps it shut; window-far-walker old 0 of 2, new 3 of 3). Its walls came down and went up again five times in 11 minutes, each time a little shorter of blocks; the sixth time, at 175:02, a fireball having set it alight, it left a gap, and with 15 blazes within 20 blocks its turn set off away from the spawner; on fire, it ran 9 and then 12 blocks, from 15 health to 9, ate, and burned to death at 175:39 with everything it had: the 6 rods, the bow and 24 arrows, the iron sword, armour and shield (fixed: perch walls leave their side cells standing; perch-walls-twice by hand old 24 netherrack lost and no side left, new 12 lost and 6 left standing as walls). It spent the night in a hole near its spawn (176:14 to 184:54); with no weapon it ran from creepers 37 times in under 5 minutes, and a creeper that went off beside it at 189:20 took it from 20 health to 3 (the code this ran on was from before the creeper-chase fix above). It made a stone pickaxe and sword by 190:31, walked back down to its portal (192:38 to 197:14) and was in the Nether at 197:22 with no armour. At its death spot at 200:08 it had picked up 3 netherrack and some crimson stems and roots, 15 stacks still lying there, when a wither skeleton hit it from 20 health to 15, withering took it to 11, and two skeletons shot it dead at 200:53. After another night in a hole it cut 3 acacia logs, and from 206:10 to 206:45 every walk to stone was "no way there" from where it stood, the pathfinder searching no further than its own cell, 27 turns in 36 s, until an `explore` turn walked it 29 blocks north. It made its tools again (207:38), walked back to its portal (208:30 to 213:35), went through at 213:43 and fought piglins and hoglins on the way to its second death spot (down to 8 health at 215:34); there it built down 6 blocks and left the 8 stacks it found there out of reach (217:40). Going back for food at 8 health through the rock, its tunnels stopped at once 8 times in 3 s at a crimson fungus (218:45) and 9 times in 3 s at weeping vines (221:07), each time until a "move on" turn walked it 32 or 34 blocks south (fixed: the plant is broken first; tunnel-vines old 0 of 2, new 3 of 3). Two turns could not get into its portal ("no time left", 224:36, 225:29); it went through at 225:39, climbed from y −55 to y 47 in three turns, killed pigs, smelted iron and remade an iron chestplate and a shield by 235:25, climbed to the surface at y 86 at 236:08, looked for spiders for three turns with none in sight, and had just cut 5 birch logs when the 4-hour limit stopped it at 239:10. Its pictures turn one way and straight back at 922 of 29247 pairs (3.2%), with no more than 24 in any minute (the worst in the 217th minute of pictures, on its walk among piglins and hoglins to its second death spot), 550 of them with the camera under a roof and 107 in a wood's canopy |
| 73 | 18/25, 1 death, 249 turns, 222 LLM calls, stopped by hand after 190 minutes, walled in on its own bridge one wide 13 blocks from a blaze spawner, with no rods (see the last column); video kept, not uploaded | A new world, started near its spawn so that the first ring of strongholds is a walk away. Wood at 0:29, the stone pickaxe at 0:56, a weapon at 1:11, the furnace at 1:36, food at 2:51 (5 LLM calls), torches at 3:11, the bed at 4:37 (4 LLM calls), the iron pickaxe at 6:04 (2 LLM calls) and armour and shield at 10:46 (7 LLM calls). The water bucket took 28 LLM calls and nearly 10 minutes, to 20:25: on a mountainside with the nearest water 30 to 60 blocks off and down in the rock, six of its walks ran out of time on the way, and each time it passed that water over and explored for other water (since changed: a walk still gaining ground goes on; see `fillBucket`; the far-bucket check old 0 of 2, new 3 of 3). It dug 32 snowballs from snow blocks for the bow-and-arrows milestone at 21:24 (2 LLM calls), slept at 22:32, dug straight down from y 115 to y −14 in two turns (23:59, 25:01), mined 3 diamonds and had the diamond pickaxe at 26:25 (9 LLM calls) and iron leggings and boots by 30:31. It cast obsidian at a lava pool at y −55 (31:30 to 35:44, 13 LLM calls; it slept there at 33:15), made a flint and steel, built and lit its portal there at 36:55 (2 LLM calls), made the gold helmet at 38:31 (2 LLM calls) and was in the Nether at 38:40. Its search for a fortress (38:42 to 73:43, 37 legs of `findFortress`) went as far as 546 blocks east of its portal, 193 west and 318 south, was out of blocks on its own bridges 10 times and went back to rock for more, made stone pickaxes 8 times, and found none; the fortress it found later is 504 blocks south of that portal. At 74:34, its walk through a basalt delta 20 blocks over the lava sea out of time twice with basalt half dug, it fell from y 51 into the lava at (−217, 31, 349) and burned to death at 74:39 with all it had: it had come down off a hop onto the edge of a block, and a full stop of its walk put it in the middle of the open cell beside it, as the record of its position shows (fixed: a full stop that would put the bot over a drop leaves it where it stood, between ticks too; recentre-edge old 0 of 2, new 3 of 3). It made a stone pickaxe and sword again (77:50, 78:03), an iron chestplate and a shield (83:32), cooked pork and beef and cut 37 stone for blocks, and walked back down to its portal at y −55 (84:24 to 101:16), breaking a skeleton spawner on the way at 98:14; it was in the Nether again at 101:20. This time its search went 63 blocks north and then south, and a fortress was in sight at 107:23, 100 blocks off. By the spawner at (123, 63, 611) from 115:07 it was walled in by the reflexes on its perches again and again, at 9 health at worst (115:32, on fire), boxed covered ways out from 6 to 11 blazes (116:35 to 128:46) and kept walls as a camp for 7 minutes (119:37 to 127:06), with no rods. At 129:37, with 12 blocks left, it kept the reflexes' walls on its own bridge one wide at (113, 55, 608), 13 blocks from the spawner and 10 blocks over a warped forest, as a camp with nothing to shoot with, and there it waited an hour at full health, each turn "walled in by the reflexes with 7 to 13 blazes about: they fight from the walls", and killed none, until it was stopped by hand at 190:02 (since changed: `dropOutOfWalls` digs down out of such walls to the ground and off through the rock; scenario `bridge`, see Testing; not yet in a live run). Its pictures, counted on the scene alone (the inventory panel, new in this recording, stands still on screen and holds the count over the whole picture down to 5), turn one way and straight back at 479 of 23348 pairs (2.1%), with no more than 25 in any minute (the worst in the 57th minute of pictures, on its fortress search), 272 of them with the camera under a roof and 16 in a wood's canopy; recording 72 counted the same way turns back at 1357 of its 29247 (4.6%) |
| 74 | 18/25, 0 deaths, 129 turns, 105 LLM calls, stopped by hand after 90 minutes on its way back to its portal for food, with no blaze rods (see the last column); video kept, not uploaded | A new world. Wood at 0:53, the stone pickaxe at 1:22, a weapon at 1:38, the furnace at 1:59, food at 3:21 (6 LLM calls), torches at 3:58 (2 LLM calls), the iron pickaxe at 6:36 (2 LLM calls) and armour and shield at 9:33 (3 LLM calls). The water bucket took 11 LLM calls, to 17:50: its walks to water down in the rock now went on while they gained ground (new since recording 73), but two of them ran out of the turn's time 20 and 7 blocks from the water (12:00, 14:38), and one between them gave up after 15 s of digging stone 7 blocks from its start, after which a turn went exploring; it filled the bucket on its fourth walk, after two night turns after spiders. It made its arrows from gravel's flint and chickens' feathers, 32 by 27:10, made its bed from sheep's wool at 24:15 and cooked beef, mutton and chicken for the Nether (24:51 to 26:02). Its iron pickaxe wore out at 29:41 and it made a stone one and an iron one again (30:07, 31:36); with string from a spider the fight reflex killed at 29:47, the bow came at 32:22 (16 LLM calls). It dug straight down from y 94 to y 29, mined 3 diamonds and had the diamond pickaxe at 35:42 (5 LLM calls) and iron leggings and boots by 37:59. It cast obsidian at two lava pools at y −55 (40:22 to 47:59, 15 LLM calls; it slept there at 40:35 and ran from a warden twice, at 46:22 and 46:36), built and lit its portal there at 48:30 (2 LLM calls), made the gold helmet at 50:58 (3 LLM calls) and was in the Nether at 51:28. Its search went west, and a fortress was in sight at 55:09, 126 blocks off, some 360 blocks from its portal. On its own bridge one wide, 32 blocks over the ground, it was walled in by the reflexes 8 times from 57:14 to 68:55, each time for a lone blaze hovering 26 to 32 blocks off (once for a ghast 45 off, which it shot dead from a window at 68:10), and went 16 blocks in all between them: from those walls it shot only at blazes within 24 blocks (fixed: 32 from walls on a one-wide perch; scenario `tower-blaze-far`, old 0 of 2, new 3 of 3). Walled in again on a fortress walkway at 70:50, it shot a blaze dead from a window at 71:30 (3 shots), and no rod fell. At the spawner at (−661, 58, 80) from 73:52, a skeleton's arrows and a blaze's fire took it from 20 health to 12; it was walled in (74:26) and boxed a covered way 25 steps out from 5 blazes, 2 skeletons and a wither skeleton (75:14). Healing after those fights had eaten most of its food (7 cooked pieces since it came through), and at 75:19 it set off back to its portal, 565 blocks off (since changed: food for the Nether is stocked up to 96 points, not 60; not yet in a live run). On the way, withered twice by wither skeletons, it was walled in at 12 health (79:17), tunnelled 24 blocks off from 2 blazes and 2 wither skeletons (80:40), cooked its last 2 raw chickens (81:12) and turned back for the spawner, killed 2 wither skeletons from a pillar (81:39, down to 9 health) and one with the sword (82:31), set off back for food again with none left at 83:23, and on its way shot a blaze dead with 3 arrows at 83:53, again with no rod. It was walking back to its portal, 174 blocks off, making a stone and then a wooden pickaxe on the way for the netherrack, when it was stopped by hand at 90:03. Its pictures, counted on the scene alone, turn one way and straight back at 285 of 11352 pairs (2.5%), with no more than 22 in any minute (the worst in the 24th minute of pictures, in a birch wood after sheep for its bed), 191 of them with the camera under a roof and 53 in a wood's canopy; recording 73 counted the same way turns back at 479 of its 23348 (2.1%) |
| 75 | 18/25, 3 deaths, 281 turns, 227 LLM calls, stopped by hand after 164 minutes to start recording 76 with the fixes below; video kept, not uploaded | A new world. Wood at 0:38, the stone pickaxe at 1:02, a weapon at 1:14, the furnace at 1:42, food at 3:10 (5 LLM calls), torches at 3:45, the bed at 5:12 (4 LLM calls), the iron pickaxe at 6:47 (2 LLM calls), armour and shield at 10:45 (5 LLM calls) and the water bucket at 12:21 (2 LLM calls). It broke gravel for flint and had 24 arrows by 19:01, feathers running short. It mined 7 diamonds and had the diamond pickaxe at 30:32 (4 LLM calls). The bow stage took 16 LLM calls, a night of them up for spiders, and was done at 37:48 with 32 snowballs dug out of snow blocks, with no bow. Down for lava it broke three cave spider spawners in a mineshaft (40:20 to 46:52; the last two in the worst minute for the camera, below) and left a fourth it could not break, and came away with 17 string from cave spiders in all; it never made the bow from them (fixed: a bow from the string carried, at any stage past the weapon; unit test; not yet in a live run). In the deep dark at y 7 a stair step and a tunnel step were refused 9 times in 18 turns, 43:29 to 44:11, "occupied by sculk_vein" (fixed: sculk vein takes a placed block; scenario `sculk-place`, old 0 of 2, new 3 of 3). Obsidian took 44 LLM calls, cast at y −55, to 56:02; it built and lit its portal there at 56:24 (2 LLM calls), made the gold helmet at 59:46 (4 LLM calls) and was in the Nether at 60:03 with 26 arrows, 41 snowballs and 17 string. Its search went west, and a fortress was in sight at 66:09, 122 blocks off. At 67:14 it came down off a stair of its own at the end of its one-wide bridge and fell 28 blocks into the lava sea, losing everything, the iron armour, the gold helmet and the diamond pickaxe among it (fixed: `killBlazes` goes over to a fortress floor more than 16 blocks off first; scenario `perch-walk`, old 1 of 2, new 4 of 4; the fall itself not reproduced). Back in the Overworld it made its pickaxe, sword, food and armour again, crafted its first bow at 88:23, tried for more arrows at 91:22 and went back through the portal at 98:32 in an iron chestplate alone, with no gold helmet (fixed: the gold helmet is made again before going back; 2 of 2 live runs made one). From 103:16 to 113:53, on its bridges and the fortress's walkways, the reflexes walled it in again and again for ghasts and blazes, and from windows it killed none; it shot a blaze dead with 3 of its 8 arrows at 115:06 (no rod fell), killed 4 wither skeletons with the sword from 115:13 to 115:55, had no arrows left at 117:04 and went on with the sword (fixed: back through the portal for arrows; live, old 0 of 1, new 2 of 2), and killed another wither skeleton at 122:42. Nearly out of food by the spawner at (−661, 58, 80), it set off back for its portal, 628 blocks off, at 123:45; walled in by the reflexes among blazes there, it killed 2 with the sword (124:12, 128:22), for 1 rod, and cooked its last raw chicken (128:12). On its way back, on a bridge that ended over the lava, its walk was refused 12 times, 0 blocks each, from 132:34, and a blaze killed it there at 134:07 (fixed: back along its own trail; scenario `trail-back`, old 0 of 2, new 3 of 3). It armed again in the Overworld and went back through for its things at 147:18, again with no gold helmet; piglins hurt it on a pillar, a skeleton and a ghast took it down to 5 health, and with food at 16 and nothing to eat it walked on toward the spot where it had died, and a blaze killed it 8 blocks from it at 155:18 (fixed: back for food before the things at 10 health or less with nothing to eat; unit test; not yet in a live run). Back in the Overworld it made a stone pickaxe and a sword and set off for its portal again by night; zombies, a skeleton and a creeper took it down to 8 health, and from a dirt pillar it killed 3 zombies, at 4 health (159:21). It was stopped by hand at 164:15. Its pictures, counted on the scene alone, turn one way and straight back at 664 of 20248 pairs (3.3%), with no more than 21 in any minute (the worst in the 49th minute of pictures, in the mineshaft fighting cave spiders and breaking their spawners), 412 of them with the camera under a roof and 65 in a wood's canopy; recording 74 counted the same way turns back at 285 of its 11352 (2.5%) |
| 76 | 18/25, 4 deaths, 371 turns, 315 LLM calls, stopped by hand after 243 minutes to start recording 77 with the fixes below; video kept, not uploaded | A new world. Wood at 0:53, the stone pickaxe at 1:21, a weapon at 1:32, the furnace at 1:56, food at 3:26 (5 LLM calls), torches at 4:00, the iron pickaxe at 6:29 (2 LLM calls), armour and shield at 9:21 (3 LLM calls) and the water bucket at 13:10 (5 LLM calls). It crafted a bow from 3 string at 18:10 and had bow and arrows at 23:01 (10 LLM calls), the diamond pickaxe at 28:14 (11 LLM calls), obsidian at 38:35 (12 LLM calls), its portal at 40:11 (2 LLM calls) and the gold helmet at 41:52 (2 LLM calls), and was in the Nether at 42:35. Its search went west, the reflexes walling it in again and again for ghasts and blazes from 46:34, to a fortress with a blaze spawner at (−661, 58, 80); from 53:55 to 62:31 `killBlazes` got no rods: wither skeletons, skeletons and a magma cube took it down to 10 health three times, and the two blazes it killed (57:25, 61:39) dropped none. It set off back for food to its portal, about 640 blocks off, at 63:26; the walk took it down under the lava sea to the bedrock at y 3 to 7, where from 67:11 to 73:11 gravel fell on its head 14 times and, with nothing to eat, took it from 17 health to 1 (fixed: over the sea on a bridge of its own, the blocks for the way across got first, a cost for steps under the sea, and walks that look first at ways at the sea's level or above; scenario `sea-stop`, old 0 of 2, new 4 of 5). Through the portal at 75:14 and up out of the portal's pit, at 1 health it ran from a spider, a creeper and a zombie and died at 77:00 (slain by the spider, the game said), and again by the spawn point at 78:21 among zombies, with nothing on it. It had its things back at 80:52, made a bed at 82:21 and food, and went back through at 97:49. Two blazes it shot dead at 123:00 and 123:17 dropped no rod; out of blocks at the end of its own bridge, a gap on every side, from 121:56, it burned to death at 125:11 (fixed: back to rock along its own bridge for more blocks; scenario `bridge-out`, old 0 of 2, new 3 of 3). It armed again and went back through for its things at 135:38, got within 68 blocks of them at 143:39 among skeletons and a ghast, and turned back for food, back in the Overworld at 151:54. Making its food, armour, stone pickaxe and gold helmet again took to 190:12, with a night up for spiders; it went through at 198:04 with 32 snowballs (the bow stage counts them) and 6 string it never made into a bow (the bow from the string carried came after this run's code; unit test; in recording 77's code). Walled in by the reflexes beside the spawner at (−661, 58, 80) with no bow, it killed no blaze from 220:43 to 227:49; at 236:11 it tunnelled 17 blocks away from 7 blazes and a magma cube, killed a blaze with 8 snowballs at 236:45, and a wither skeleton killed it at 237:06, burning, as it ran. It made its pickaxe, weapon and food again and was stopped by hand at 242:59. Its pictures, counted on the scene alone, turn one way and straight back at 966 of 29696 pairs (3.3%), with no more than 27 in any minute (the worst in the 72nd minute of pictures, on its way back for food by the bedrock under the lava sea), 636 of them with the camera under a roof and 125 in a wood's canopy; recording 75 counted the same way turns back at 664 of its 20248 (3.3%) |
| 77 | 17/25, 0 deaths, 175 turns, 150 LLM calls, stopped by hand after 85 minutes to start recording 78 with the fixes below, on its way back to its portal for food with no blaze rods; video kept, not uploaded | A new world. Wood at 0:30, the crafting table at 0:32, the wooden pickaxe at 0:35, the stone pickaxe at 0:58, a weapon at 1:13, the furnace at 2:00, food at 3:26 (5 LLM calls), torches at 4:03, the bed at 5:20 (3 LLM calls), the iron pickaxe at 7:02 (2 LLM calls), armour and shield at 12:06 (7 LLM calls) and the water bucket at 14:15 (4 LLM calls). On a snowy mountain, it finished the bow-and-arrows stage at 18:34 (5 LLM calls) on 8 arrows and 36 snowballs from snow blocks, with no bow yet. It had the diamond pickaxe at 21:18 (6 LLM calls), obsidian at 29:53 (10 LLM calls) and its portal, at y −54, at 30:16 (2 LLM calls). With no gold ore near, the gold helmet was set aside at 33:59; up at night for spiders, it made a bow from 3 string with its last log at 39:32 (no tree within the 16 blocks it is told of; fixed: logs from a tree further off before going through; unit test; not yet in a live run), and went back down. Back to the gold helmet at 41:16 with gold ore in sight, it smelted 6 gold ingots, and from 43:57 to 44:43 its golden helmet "produced nothing: no free slot in the bag for it, and nothing to drop as junk" 10 times in 12 turns (fixed: a junk stack thrown out of the table's window just before the result is taken; scenario `full-bag --case pocket`, old 0 of 2, new 3 of 3). It set the helmet aside again and was in the Nether at 45:35 with a stick and no logs. Its stone and iron pickaxes wore out on its first search call, and its search went west to recording 76's fortress, with the blaze spawner at (−661, 58, 80). From a window in walls on its own one-wide bridge it shot a blaze dead at 51:30 and another at 52:18, whose rod fell 31.5 blocks off and was never picked up (gone at 57:01); with no arrows left and 39 snowballs it was walled in by the reflexes 10 times from 52:24 to 57:56 for blazes 18 to 32 blocks off and opened no window, until at 58:41 it had 9 blocks left, too few to wall in by the spawner (fixed: snowballs thrown from a window in walls on a one-wide perch; scenario `tower-blaze-snow`, old 0 of 2, new 3 of 3). At 61:55, nearly out of food, it set off back to its portal, 540 blocks off. Its diamond pickaxe wore out at 64:33, and with no table and no planks it dug on by hand, 1 to 14 blocks a call; its first walk back had gone down from (−612, 43, 59) to y 18 under the lava sea, and it stayed 17 to 23 blocks up from then on, with lava running in on it at 71:25; from 84:16 it was at (−348, 22, 43) with lava over it every way, every call 0 blocks, when it was stopped by hand at 84:48 (since changed: a cost for steps under the lava sea, and walks that look first at ways at its level or above; scenario `sea-stop`, on the same terrain, new 4 of 5). Its pictures, counted on the scene alone, turn one way and straight back at 278 of 10722 pairs (2.6%), with no more than 18 in any minute (the worst in the 62nd minute of pictures), 223 of them with the camera under a roof and 16 in a wood's canopy; recording 76 counted the same way turns back at 966 of its 29696 (3.3%) |
| 78 | 15/25, 1 death, 573 turns, 553 LLM calls, stopped by hand after 100 minutes to start recording 79 with the fixes below; video kept, not uploaded | A new world. Wood at 0:42, the crafting table at 0:44, the wooden pickaxe at 0:47, the stone pickaxe at 1:10, a weapon at 1:25, the furnace at 2:00, food at 3:36 (4 LLM calls) and torches at 4:12; with no sheep found, the bed was set aside at 5:17. The iron pickaxe at 6:21 (2 LLM calls), armour and shield at 11:15 (4 LLM calls) and the water bucket at 13:06 (4 LLM calls); with no chickens or spiders found, the bow and arrows were set aside at 21:14. It dug a shaft one block wide 65 blocks straight down for diamonds and had the diamond pickaxe at 23:48 (4 LLM calls) and obsidian at 32:40 (10 LLM calls). At 32:59 it fell 25 blocks down its own shaft at (−251, −1, 285) and died, losing all it had, the 10 obsidian, the diamond pickaxe and the iron armour among it: sprinting after coal it had just dug beside the shaft, it was put over the shaft by a full stop in the air (fixed: scenario `shaft-lip`, old 0 of 2, new 3 of 3), and, its bag full, the fall let the drop-junk reflex start, which dug a hole for the junk with the pickaxe in hand, so that no water was poured (fixed: scenario `fall-full-bag`, old 0 of 2, new 3 of 3). It made a wooden pickaxe to dig down to its things and was 47 blocks from them at 35:52 when a creeper and a zombie drove it up a dirt pillar at 7 health (36:25); it came down at 38:01, its things by then 5 minutes on the ground, as long as dropped things last. It made its stone pickaxe, a sword, food, an iron chestplate and a shield again by 47:30, and from 48:07 to 99:44, around the bed (made at 58:07, 10 LLM calls) and the bow and arrows (82:35, 31 LLM calls) it had set aside earlier, its turns for the portal failed 330 times on "A portal frame needs 10 obsidian (have 0)" (fixed: until the portal is lit, 10 obsidian must be carried, and the iron and diamond pickaxes to get more; unit test; not yet in a live run). It was stopped by hand at 99:47. Its pictures, counted on the scene alone, turn one way and straight back at 626 of 12519 pairs (5.0%), with no more than 24 in any minute (the worst in the 23rd minute of pictures, digging its shaft and mining the diamonds), 105 of them with the camera under a roof and 389 in a wood's canopy; recording 77 counted the same way turns back at 278 of its 10722 (2.6%) |
| 79 | 11/25, 0 deaths, 25 turns, 25 LLM calls, ended after 12 minutes when the machine it ran on restarted, making its water bucket; video made from its pictures afterwards, kept, not uploaded | A new world. Wood at 0:54, the crafting table at 0:56, the wooden pickaxe at 0:59, the stone pickaxe at 1:14, a weapon at 1:30, the furnace at 1:56, food at 3:15 (4 LLM calls), torches at 4:08, the bed at 5:28 (3 LLM calls), the iron pickaxe at 7:00 (3 LLM calls) and armour and shield at 9:55 (3 LLM calls); it was making its water bucket when it stopped at 12:01, too soon for any of recording 78's fixes to come into play. Its pictures, counted on the scene alone, turn one way and straight back at 15 of 1661 pairs (0.9%), with no more than 5 in any minute (the worst in the 3rd minute of pictures), 1 of them with the camera under a roof and 13 in a wood's canopy; recording 78 counted the same way turns back at 626 of its 12519 (5.0%) |
| 80 | 18/25, 1 death, 290 turns, 237 LLM calls, stopped by hand after 187 minutes to start recording 81 with the fixes below; video kept, not uploaded | A new world. Wood at 0:47, the crafting table at 0:54, the wooden pickaxe at 0:56, the stone pickaxe at 1:19, a weapon at 1:35, the furnace at 2:05, food at 3:58 (4 LLM calls) and torches at 4:58 (2 LLM calls); with no sheep found, the bed was set aside at 7:57. The iron pickaxe at 11:35 (4 LLM calls) and armour and shield at 14:49 (2 LLM calls). Making its water bucket, from 19:52 it went by turns for two zombies in a cave beside its shaft, out of reach both ways, 8 fights in 3.5 minutes (fixed: the walkers by a fight that cannot get at its mob are left alone too; scenario `penned-pair`, old 0 of 2, new 3 of 3), and had the bucket at 23:28 (9 LLM calls). With no chickens or spiders found, the bow and arrows were set aside at 39:41. The diamond pickaxe at 42:55 (6 LLM calls), obsidian at 52:24 (13 LLM calls), the portal at 53:46 (3 LLM calls) and the gold helmet at 55:03 (2 LLM calls); the bow and arrows set aside earlier were counted made at 57:08 (8 LLM calls), climbing back up for food. Through the portal at 63:33 (14 LLM calls). It saw a fortress 105 blocks off at 68:58, was walled in on one-wide perches by blazes and tunnelled away from 3 blazes, a skeleton and a wither skeleton, and at 76:18, out of cooked food 504 blocks from its portal, it went back for food; the trip back and in again took 19 minutes, and on the way its first diamond pickaxe wore out (it made a second from the diamonds it carried). Back at the fortress, at 103:33 a wither skeleton killed it at (83, 53, −411): the fight and flee reflexes took turns against it, a magma cube and a blaze, fleeing from 10 health, withering, took it to 5, and walling in, to 3. It lost all it had: the diamond pickaxe, the iron armour and gold helmet, the iron sword, the bow, 21 arrows and 5 diamonds. Back to life in the Overworld it was still counted as withering 9 minutes later (fixed: effects are cleared at death; scenario `effects-death`, old 0 of 2, new 3 of 3), and its turns walked it 5 minutes down its mine to its portal before `recoverItems`, there, found that its things lay where it had fled 3 mobs, and left them: at death the place had been looked up in the Overworld (fixed: it is looked up where the bot died, and as things on the far side of a portal do not age while the bot is away, they are now kept for when it has a sword and two pieces of armour again, the prompt saying so; unit tests; not yet in a live run). It made its tools, food, an iron chestplate and shield, a bow, an iron sword, 10 arrows, the gold helmet and the bed (142:49, 5 LLM calls) again and went back through at 147:21. Its iron pickaxe wore out at 149:09; at the fortress from 154:41 it killed 2 blazes from walls, one dropping a rod 25 blocks off that it never got to, and at 164:44, with too few arrows left, it set off back for feathers and flint toward its portal, 378 blocks off at y 45. The walk climbed from y 55 to 111 in its first three calls (fixed: Nether walks climb no higher than they must; scenario `sea-stop` from that walk's start on fresh terrain, old 2 of 3 at the portal, up to y 96 to 115, new 3 of 3, never over y 69; not yet in a live run), the three stone pickaxes it made from the stone it kept back were worn out by 170:07 (6 were kept back in the Nether, two pickaxes' worth), and it dug on by hand at y 112, 5 to 13 blocks a call for 12 calls, until at 181:38 it gave the bow up and went back toward the fortress (fixed: 15 kept back, five pickaxes' worth; unit test; not yet in a live run). It was stopped by hand at 187:20. Its pictures, counted on the scene alone, turn one way and straight back at 848 of 23025 pairs (3.7%), with no more than 20 in any minute (the worst in the 169th minute of pictures), 521 of them with the camera under a roof and 132 in a wood's canopy; recording 78 counted the same way turns back at 626 of its 12519 (5.0%) |
| 81 | 18/25, 1 death, 264 turns, 210 LLM calls, stopped by hand after 171 minutes, walled in by a spawner with no cooked food left; video kept, not uploaded | A new world. Wood at 0:31, the crafting table at 0:33, the wooden pickaxe at 0:36, the stone pickaxe at 0:59, a weapon at 1:14, the furnace at 1:35, food at 2:56 (4 LLM calls), torches at 3:27, the bed at 4:45 (3 LLM calls), the iron pickaxe at 6:30 (3 LLM calls), armour and shield at 8:25 (2 LLM calls) and the water bucket at 11:47 (5 LLM calls). With no chickens or spiders found in 20 turns, the bow and arrows were set aside at 26:48. The diamond pickaxe at 29:49 (5 LLM calls), iron leggings and boots at 32:30, obsidian at 43:35 (15 LLM calls), the portal at 44:31 (2 LLM calls) and the gold helmet at 48:13 (5 LLM calls); through the portal at 48:45. It found a fortress at 55:01 and had its first rod at 57:29. At 67:59, four wither skeletons on it, it went up a 5-block pillar with a blaze 15 blocks off, killed three of the skeletons from the top while burning, and at 68:28, 27 s after it was up, a blaze's fireball killed it there (fixed: up its own pillar with a blaze in sight, it walls in on top; scenario `pillar-blaze`, old 3 of 3 alive but at 7.7, 2.3 and 6.9 health at the lowest, new 3 of 3 never set alight and at 19 health throughout). It lost all it had: the diamond pickaxe, 9 diamonds, the iron sword, the iron armour and gold helmet, the shield, its bow and the rod. Back to life in the Overworld, its next four calls went back for them toward its portal at y −55, 90 blocks across and then a shaft dug straight down from y 112 to y −37, and in the fifth, at 73:33, `recoverItems` found that they lay where 6 wither skeletons and a blaze had been and left them; they were never fetched (this run's code was older than the fix in recording 80's row, which looks the place up where the bot died and keeps it for when it has a sword and armour again). It made its tools, food, an iron chestplate and shield and the gold helmet again; its walk back down to the portal from 108:51 went 24 blocks down, then 45 up, then 57 down in three calls, before it climbed up again for spiders before the night. An iron sword at 117:00, the bow and arrows at 123:46 (33 LLM calls) and 46 arrows, and through the portal again at 136:50, about 550 blocks from its fortress's spawner. From 145:05 the reflexes walled it in on a bridge one wide, 16 to 21 blocks from the spawner, and it fought from windows in the walls, each fight from 20 health to 11 or 12 for one or two blazes; three blazes dropped rods 22 to 34 blocks off from 145:28 to 146:56. At 146:23 it boxed a way out 1 step "from" the spawner, 22 blocks off, with 6 wither skeletons round its walls, marked a crowd of blazes left there, and let the three rods lie until each was gone after 300 s, 150:28 to 151:56 (fixed: it leaves from the spawner only with three or more blazes within 20 blocks and the spawner within 20, and keeps clear only of a crowd with three or more blazes in it; unit test; not yet in a live run). Two more rods, 31 and 19 blocks off, were gone at 158:38 and 159:30 while it was walled in with 8 to 14 blazes about. At 155:59, at full health in walls 16 blocks from the spawner with 14 blazes about, it opened a window and went from 20 health to 8 in 9 s for one blaze killed with 7 shots (fixed: the window is shut under 16 health while the bot burns, as the fire takes about 4 more after a hit; scenario `window-crowd`, old 0 of 3, new 3 of 3). It ate 22 things in the 13 minutes from 144:57, its last cooked chicken at 155:10, then beef and 3 rotten flesh, and from 156:56, about 550 blocks from its portal with only raw chicken left, every call went back for food (fixed: the food margin to go back with grows with the way back, 16 points and one more for each 16 blocks past 64, 48 at most; unit test; not yet in a live run); each of those 19 calls stayed 15 s in the reflexes' walls, 5 to 16 blazes about, with no rock to tunnel off through and too few blocks for a covered way. It was stopped by hand at 171:12. Its pictures, counted on the scene alone, turn one way and straight back at 752 of 21094 pairs (3.6%), with no more than 23 in any minute (the worst in the 130th minute of pictures), 438 of them with the camera under a roof and 128 in a wood's canopy; recording 80 counted the same way turns back at 848 of its 23025 (3.7%). |
| 82 | 15/25, 2 deaths, 438 turns, 428 LLM calls, stopped by hand after 49 minutes, in a loop beside the portal frame it had built, which never lit; video encoded from its pictures afterwards (the stop cut the encode short), kept, not uploaded | A new world. Wood at 0:29, the crafting table at 0:31, the wooden pickaxe at 0:34, the stone pickaxe at 0:53, a weapon at 1:08, the furnace at 1:32, food at 3:16 (4 LLM calls) and torches at 4:05 (2 LLM calls). At 4:28, walking down a hillside to make a bed, it slid along a dirt bank's corner, crouched at the edge, into a hole 25 blocks deep at (−334, 98, 251) and died, losing all it had (fixed: scenario `corner-hole`, old 0 of 2, new 3 of 3; see the edge guard). Its walks back to its things, 50 blocks off, stood for 8 to 9 s at a time on a block that would not go down ("Stuck: placing for 8s ... and it does not take", 8 to 21 failed placements a walk, five walks from 5:00 to 9:04): the pathfinder had dropped the step aside its plan began with and put the block into the cell the bot stood in (fixed: no planned block in the cells the bot stands in when the search begins, but by a tower step; scenario `tower-place`, old 1 of 6 rounds up, new 5 of 5; not yet in a live run). Running from mobs at dusk on the way, it was shot dead by a skeleton at 8:25 at (−308, 86, 270), and at 9:30 its things were gone. It waited out the night in a covered hole (9:30 to 18:34), made its tools, food and a furnace again, and the bed at 22:56 (5 LLM calls). The iron pickaxe at 25:01 (3 LLM calls), armour and shield at 27:56 (4 LLM calls), the water bucket at 29:46 (2 LLM calls), a bow from spider string and the bow-and-arrows stage on 36 snowballs dug from snow blocks at 32:08 (5 LLM calls), the diamond pickaxe at 34:24 (4 LLM calls) after a shaft 66 blocks straight down, and obsidian at 42:31 (7 LLM calls), cast at a lava pool at y −55. It built its portal frame there at 43:57, at (−411, −55, 377), and it did not light: two gravel had fallen onto the frame's inside bottom. From then on `buildNetherPortal()` threw "A portal frame needs 10 obsidian (have 0)" 272 times in 364 turns, between tunnel calls that went 0 blocks for lava ahead (fixed: gravel or sand fallen into a frame is dug out before it is lit, and such a frame counts as one to light again; scenario `portal-relight --case gravel`, old 0 of 2, new 3 of 3; not yet in a live run). It was stopped by hand at 48:45. Its pictures, counted on the scene alone, turn one way and straight back at 120 of 6398 pairs (1.9%), with no more than 14 in any minute (the worst in the 22nd minute of pictures), 64 of them with the camera under a roof and 30 in a wood's canopy; recording 81 counted the same way turns back at 752 of its 21094 (3.6%). |
| 83 | 18/25, 0 deaths, 229 turns, 202 LLM calls, stopped by hand after 119 minutes, in a cave at y 58 under a mountain with no pickaxe, its explore calls moving 0 or 1 blocks (see the last column); video kept, not uploaded | A new world. Wood at 0:30, the crafting table at 0:32, the wooden pickaxe at 0:35, the stone pickaxe at 1:22, a weapon at 2:02, the furnace at 2:52, food at 4:21 (5 LLM calls), torches at 5:01, the bed at 6:35 (3 LLM calls), the iron pickaxe at 9:13 (4 LLM calls) and armour and shield at 12:57 (5 LLM calls). The water bucket took until 30:30 (43 LLM calls): it ran out of time on its way to a pool it had seen and explored on, into mountains with no water within 48 blocks, and later, 9 blocks from cave water when its turn ran out, was sent exploring and climbed 54 blocks out of the ground (fixed: water seen is remembered and gone back to, and a failure that says "again to go on" is never "nothing in range"; unit tests; not yet in a live run). The bow and arrows at 32:57 (2 LLM calls), the diamond pickaxe at 36:04 (7 LLM calls), obsidian at 44:14 (12 LLM calls), the portal at 44:37 (2 LLM calls), built at y −54 in the deep dark, where its tries at blocks for the Nether tunnelled 0 blocks by sculk (fixed: a try that tunnelled or mined 0 ends it too; unit test; not yet in a live run), the gold helmet at 46:33 (4 LLM calls) and into the Nether at 46:52 (5 LLM calls). A fortress came in sight at 53:13, 123 blocks off. By its first spawner the reflexes walled the bot in from 3 blazes at 54:05, killed 2 with the iron sword and 6 arrows (health 13), walled it in again at health 8, and dashed out of the walls for the one rod that dropped at 55:32; at 56:19 it boxed a way out 22 steps from 4 blazes. At a second spawner, at (−124, 72, −613), the reflexes killed 2 more with the sword and 2 arrows at 61:00 (no rod dropped), and at 62:49 it tunnelled 24 blocks away from 4 blazes with its arrows gone, 1 rod carried, and was sent back through its portal for feathers and flint. Hiding from 4 to 6 blazes, it boxed a way out at 66:02 and went straight for its portal 650 blocks off, digging some 600 netherrack on the way: the diamond pickaxe wore out, then stone ones made from the cobbled deepslate it carried and a wooden one from its last logs (fixed: home along its own trail; scenario `trail-home`, old 0 of 2, new 3 of 3; not yet in a live run). It came out of its portal at 76:54 at y −54 with no pickaxe and no wood, slept (the bed, set down a block from the portal, was broken in the morning and not got back, with 6 slots free in its bag; fixed: no bed within 2 blocks of a portal; unit test; not yet in a live run), and climbed toward the trees by hand and on netherrack pillars, 3 to 12 blocks a call, to y 46 by 88:04. From then on the scripted provider sent it to explore: each call climbed 4 to 12 blocks by hand and then walked on, mostly back down through the caves, by up to 13 blocks; at 92:58 a walk alone took it from y 61 to y 32; and from 103:39, in a cave at (−664, 58, 227) some 40 blocks under the trees, where the climb no longer began (it counted y 56 and up as out of the ground), its walks moved 0 or 1 blocks until it was stopped by hand at 119:09. Its pillar steps took netherrack and dirt, never the 27 gravel it carried (fixed: explore climbs on toward the sky, deep in rock at any height, and ends the call while still under rock; gravel or sand for a pillar when nothing else is left; scenario `deep-climb` on its own ground, old 0 of 4, new 3 of 3). Its pictures, counted on the scene alone, turn one way and straight back at 332 of 14844 pairs (2.2%), with no more than 13 in any minute (the worst in the 51st minute of pictures), 209 of them with the camera under a roof and 47 in a wood's canopy; recording 82 counted the same way turns back at 120 of its 6398 (1.9%). |
| 84 | 14/25, 0 deaths, 435 turns, 433 LLM calls, stopped by hand after 53 minutes, at y −54 by the deep dark with 2 of 10 obsidian cast, its last 5 minutes a turn a second (see the last column); video kept, not uploaded | A new world, the same terrain as recordings 76 to 83. Wood at 0:47, the crafting table at 0:49, the wooden pickaxe at 0:52, the stone pickaxe at 1:10, a weapon at 1:22, the furnace at 1:52, food at 3:26 (5 LLM calls), torches at 5:44 (4 LLM calls), the bed at 6:44, the iron pickaxe at 10:02 (6 LLM calls), armour and shield at 12:54 (3 LLM calls) and the water bucket at 17:40 (6 LLM calls). The bow and arrows took until 31:00 (18 LLM calls): it made the bow from string it carried at 22:37 and then broke gravel for flint, hunted chickens for feathers and cooked what it killed on the way to 33 arrows. The diamond pickaxe came at 39:47 (13 LLM calls), after it dug straight down from y 110 to y −7 and two calls at the ore, at 37:05 and 38:03, stood stuck 25 s each at one spot, one walk started over 47 times at changed blocks and the other 160 times at failed placements (failed placements are now logged; neither stall was reproduced; see Base skills). Leggings and boots took 3 more calls, to 43:36. At 44:44 it dug toward lava 13 blocks off and at 45:33 cast 2 obsidian from the two lava sources there; with no more lava in sight it tunnelled 25 blocks south to (−743, −54, 621) at 47:10, where the deep dark's sculk 8 blocks off stopped it, and from 47:16 on it went round a turn a second, `makeObsidian` "No lava" and then `find lava` "Tunnelled 0 blocks" four ways in 0.1 s, until it was stopped by hand at 52:35 (fixed: the test for a sculk stop is on the last tunnel's own result; unit test; not yet in a live run). Its pictures, counted on the scene alone, turn one way and straight back at 126 of 6519 pairs (1.9%), with no more than 16 in any minute (the worst in the 36th minute of pictures), 73 of them with the camera under a roof and 24 in a wood's canopy; recording 83 counted the same way turns back at 332 of its 14844 (2.2%). |
| 85 | 18/25, 2 deaths, 410 turns, 349 LLM calls, stopped by hand after 258 minutes, climbing out of its mine for the night's spiders and going back down toward its portal by turns (see the last column); video kept, not uploaded | A new world, the same terrain as recordings 76 to 84. Wood at 0:56, the crafting table at 0:58, the wooden pickaxe at 1:01, the stone pickaxe at 1:55, a weapon at 2:39, the furnace at 3:07, food at 4:33 (5 LLM calls), torches at 7:57 (5 LLM calls), the iron pickaxe at 11:13 (3 LLM calls), armour and shield at 14:04 (3 LLM calls) and the bed at 19:37 (5 LLM calls; set aside at 8:56 and taken up again at 18:58). The water bucket took until 26:17 (33 LLM calls): from 23:42 to 25:48, on the surface with the nearest water about 40 blocks off and 36 to 42 down in caves, eight walks in four calls ran out of path-search time and passed that water over (fixed: short walks toward it; scenario `water-deep` at its spot, old 0 of 2, new 2 of 2). The bow and arrows at 35:50 (12 LLM calls) and the diamond pickaxe at 39:17 (6 LLM calls). Obsidian took until 56:39 (22 LLM calls): from 42:34 to 48:19 four calls gave up on the lava they had seen ("No lava to fill the bucket with", the path search out of time), each sending it tunnelling on, 13 and then 32 blocks at a time, and it filled the bucket at 53:10 (fixed: it digs on to the lava; scenario `lava-far` at its spot, old 0 of 2, new 2 of 2). The portal at 56:52 (2 LLM calls), at (−476, −54, 910). Seven walks to a deepslate gold ore started over 36 to 46 times with 1 block got, three calls were given up from 58:55 to 61:45, and the gold helmet was set aside (the walk that would not end in the cell it dropped into, found in side run 13, may have been the same loop; its log does not show it; scenario `ore-beside`, old 4 of 9, new 9 of 9). Its bag full after a night at y −56, it broke its bed at 62:54 and left it lying (fixed: room first; scenario `bed-nook --full`, old 0 of 2, new 3 of 3). Iron leggings and boots at 63:41, the gold helmet at 67:15 (7 LLM calls) and into the Nether at 71:06 (11 LLM calls). Its search went east, and a fortress came in sight at 88:59, 127 blocks off and some 1270 blocks from its portal. At its first spawner it fell back from 6 blazes at 92:58, walked in beside the cage among them 81 s later, and burned to death at 94:32 with no blaze rod got, losing the gold helmet, iron armour, shield, iron sword, bow and 30 arrows (fixed: no walk in beside a spawner with four or more blazes about; scenario `walkin --room 5`, old 2 of 6, new 6 of 6). Back to life on the surface 620 blocks across from its portal, it had an iron chestplate, sword and shield again by 114:56 and went back through at 143:32; its recover walk joined its trail 1275 blocks off at the far end, dug straight at the spot through 18 calls, wore out an iron pickaxe and 6 stone ones, and at 159:34 left the items 508 blocks off (fixed: each dimension keeps its own trail, joined in the Nether only within 40 blocks; scenario `nether-recover-trail`, old 1 of 4, new 4 of 4). Sent back for food from 752 blocks out, it stood by a lava pool 135 blocks from its portal from 167:09 to 170:22, three calls failing the same waypoints (unit test; not yet in a live run); at 173:19, 2 blocks from the portal, it made a stone pickaxe and a bow and set off back to its fortress, and was sent back for food again 265 blocks out at 176:11 (fixed: on through the portal after such crafts; unit test; not yet in a live run). Through at 178:45, it made a gold helmet again at 189:31 and climbed to a snowy peak for food; at 194:54 its bag, full with 84 snowballs in 6 slots, took no stone (fixed: snowballs over 64 are junk; unit test; not yet in a live run). Back down by its portal at 200:40 it came on a zombie spawner 14 blocks from it, "could not break it", and was sent away and back past it (fixed: unit test; not yet in a live run); at 206:16, with four of its zombies on it, it ran at 12.9 health and died (fixed: with nowhere to run it fights where it stands; scenario `zombie-crowd-kit`, old 1 of 4, new 4 of 4). It came back to life about 650 blocks off, and its death note gave the items up as lying where a warden is (fixed: the spawner's zone keeps its own reason, and gear dropped there is fetched once the bot has a sword and two pieces of armour; unit tests; not yet in a live run). It had an iron sword again at 221:29, set the gold helmet aside at 251:36 with no gold ore within reach, and from 253:28 climbed from y −35 to y 78 in two calls, made a stone pickaxe, went 58 blocks back down toward its portal for the blaze rods and up again the turn after, until it was stopped by hand at 258:20 (fixed: the climb goes on past a pickaxe made on the way; unit test; not yet in a live run). Its pictures, counted on the scene alone, turn one way and straight back at 1148 of 31545 pairs (3.6%), with no more than 24 in any minute (the worst in the 120th, 164th and 179th minutes of pictures), 614 of them with the camera under a roof and 261 in a wood's canopy; recording 84 counted the same way turns back at 126 of its 6519 (1.9%). |
| 86 | 18/25, 2 deaths, 330 turns, 265 LLM calls, ended after 224 minutes when the machine it ran on restarted, digging in for the night at 8 health with nothing to eat while it hunted for food to go back into the Nether with; video made from its pictures afterwards, kept, not uploaded | A new world, the same terrain as recordings 76 to 85. Wood at 0:30, the crafting table at 0:31, the wooden pickaxe at 0:34, the stone pickaxe at 1:00, a weapon at 1:13, the furnace at 2:51 (3 LLM calls), food at 4:18 (5 LLM calls), torches at 5:44 (2 LLM calls), the bed at 7:28 (2 LLM calls), the iron pickaxe at 8:56 (3 LLM calls), armour and shield at 11:58 (4 LLM calls) and the water bucket at 15:14 (5 LLM calls). The bow was set aside at 29:27 after 18 turns with no chickens or spiders found; the diamond pickaxe at 31:16 (4 LLM calls), obsidian at 39:00 (9 LLM calls) and the portal at 39:26 (2 LLM calls), at (−160, 15, 283). The gold helmet was set aside at 41:36 with no gold ore near; the bow and arrows at 50:05 (19 LLM calls, taken up again with chickens in sight), the gold helmet at 60:12 (5 LLM calls) and into the Nether at 66:01 (25 LLM calls). Its search went east and north, and a fortress came in sight at 69:45, 103 blocks off; on its way to a spawner 100 blocks beyond, it shot 4 blazes 24 to 27 blocks off, two of them over lava or a drop, got no rod, and walled in twice; out of food in its walls with 7 wither skeletons about, it was sent back to its portal 510 blocks off at 78:45, boxed a covered way off from them, walked back along it and on past its end, and was dead among 6 at 79:47 (fixed: a crowd of walkers left under cover is gone round; scenario `crowd-round`, old 0 of 2, new 3 of 3). Back to life in the Overworld, it had a sword and iron armour again by 98:48 and a bow by 109:31, broke a cave spider spawner at 117:19 and went back through at 128:12 with no helmet (no gold ore found); it walked its trail, picked up its diamond pickaxe and iron leggings among 2 wither skeletons and 5 blazes at 135:27, and at 137:55, at 10 health, turned to fight a wither skeleton 4 blocks off, a second came, and it was dead 3 s later (fixed: scenario `wither-one-mid`, old 1 of 3, new 3 of 3). Back to life again, it had iron armour by 156:56 and string from spiders by 166:11, and set off for its portal at 169:22, about 400 blocks off and 80 down, through caves: 13 calls of 0 to 89 blocks, and two more stopped by the air reflex under water, brought it to 56 blocks off at 182:41. There, a drowning hit having taken it under 16 health with no food carried, it turned to hunting (at 186:31 two skeletons had it down to 4 health and it dug in), set off again at 193:24, its health back over 16 and still no food, and went through at 195:17 at 18 health (fixed: food to heal on first, 8 hunger points or more, at any health; unit test; not yet in a live run). It had its gear back among blazes at 200:45; at 201:21, at 6 health with nothing to eat and 6 wither skeletons and 6 blazes round its hole, it tunnelled off and walked back 487 blocks for food, through at 210:35, and was hunting at night when the machine restarted at 224:32. Its pictures, counted on the scene alone, turn one way and straight back at 1227 of 27153 pairs (4.5%), with no more than 26 in any minute (the worst in the 198th minute of pictures, on its walk back to its death spot in the Nether, then the 52nd and 22nd), 630 of them with the camera under a roof and 346 in a wood's canopy; recording 85, with the same camera, counted the same way turns back at 1148 of its 31545 (3.6%). |
| 87 | 18/25, 0 deaths, 318 turns, 249 LLM calls, stopped by hand after 214 minutes, standing on soul sand under a low ceiling in a Nether cave at (−490, 78, 84) on its way back to its portal for food; video kept, not uploaded | A new world, the same terrain as recordings 76 to 86. Wood at 0:47, the crafting table at 0:49, the wooden pickaxe at 0:52, the stone pickaxe at 1:18, a weapon at 1:30, the furnace at 2:00, food at 3:16 (4 LLM calls), torches at 3:59, the iron pickaxe at 8:41 (2 LLM calls), armour and shield at 12:32 (4 LLM calls) and the water bucket at 15:33 (5 LLM calls). The bed was set aside at 7:11 with no sheep found, taken up again at 21:47 and done at 22:02 (6 LLM calls); the bow was set aside at 26:32 with no chickens or spiders found, and done at 32:36 (19 LLM calls). The diamond pickaxe at 36:59 (16 LLM calls), obsidian at 49:24 (14 LLM calls), the portal at 50:44 (3 LLM calls), at (−187, 0, 1213), the gold helmet at 54:01 (6 LLM calls) and into the Nether at 58:09 (6 LLM calls). Its search went west, 67, 118 and 122 blocks a call, and a fortress came in sight at 63:54, 116 blocks off at (−580, 54, 65), across the lava sea and some 23 blocks below the one-wide bridge it went on to build at y 78. The hide reflex walled it in on that bridge three times by 67:11; it shot 2 blazes 20 and 15 blocks off at 67:53 and 70:57 and got no rod, and from 66:41 it had too few blocks to bridge on and its walk back for more stopped at its own walls (fixed: its own walls taken back; scenario `bridge-out --walls`, old 0 of 2, new 3 of 3). Sent home for food 561 blocks out at 73:52, it turned round for its fortress and was sent home again three times by 82:01 (fixed: unit test; not yet in a live run), and from 85:29 to 88:36 stood on soul sand at (−490, 78, 84), a lip an eighth of a block high ahead and a ceiling two blocks over it, every walk home ending where it began (fixed: the game's step up; scenario `soul-stuck --case rec87`, old 0 of 2, new 3 of 3). Its first diamond pickaxe wore out at 94:31 on its tunnels, after it had made a second from 3 diamonds it carried; it went through home at 116:41, climbed up from its portal at y 0, cooked 12 meat, slept, and was back through at 126:59. Its second diamond pickaxe wore out at 132:29 (it made a stone pickaxe from stone it carried), and its iron sword at 138:18, digging 55 soul soil at the lava sea's shore for blocks to bridge with (fixed: no digging with a sword; scenario `brick-restock --soul`, old 0 of 2, new 3 of 3). At 140:42 it again could not get over to the fortress's floor, 37 blocks off, and stood at the end of its own bridge over the lava sea from 141:15 to 154:37 (fixed: a hole in its own bridge filled on its way back for blocks; scenario `bridge-out --gap`, old 0 of 2, new 3 of 3). Sent home for food again at 154:37, it turned back toward the fortress seven times by 188:47; its stone axe wore out at 175:56, and skeletons cut short 11 of its next 18 turns with no weapon to fight them (fixed: a sword made again when none is left; unit test; not yet in a live run). From 191:31 it stood at the same soul sand spot, 24 of its calls to walk home moving 0 blocks and two turns of exploring leading it off and back, until it was stopped at 214:17. Its pictures, counted on the scene alone, turn one way and straight back at 1084 of 26260 pairs (4.1%), with no more than 28 in any minute (the worst in the 96th minute of pictures, on its walks between its fortress and its portal in the Nether, then the 173rd and 159th), 739 of them with the camera under a roof and 89 in a wood's canopy; recording 86, with the same camera, counted the same way turns back at 1227 of its 27153 (4.5%). |
| 88 | 17/25, 3 deaths, 286 turns, 249 LLM calls, stopped by hand after 188 minutes, back in the Overworld making a pickaxe after its third death; video made from its pictures afterwards, kept, not uploaded | A new world, the same terrain as recordings 76 to 87. Wood at 0:40, the crafting table at 0:42, the wooden pickaxe at 0:45, the stone pickaxe at 1:08, a weapon at 1:27, the furnace at 2:08, food at 3:32 (5 LLM calls), torches at 4:06, the bed at 4:44, the iron pickaxe at 7:21 (5 LLM calls), armour and shield at 10:11 (4 LLM calls) and the water bucket at 19:03 (17 LLM calls; from 14:02, down a mine with nothing to burn, it went for logs from under a hill's rock, 9 turns for its fuel; fixed: coal mined first under rock; the iron pickaxe stage in a pocket of stone, see `mineBlock`, old 0 of 2, new 3 of 3). The bow and arrows at 31:55 (21 LLM calls), the diamond pickaxe at 36:36 (9 LLM calls), obsidian at 41:38 (8 LLM calls) and the portal at 42:14 (2 LLM calls); the gold helmet was set aside at 45:03 with no gold ore in reach, and into the Nether at 45:12 (1 LLM call). Its search went north, 77 to 128 blocks a call, and it reached a fortress at 50:56, at (−147, 54, −533), with two spawners 105 blocks apart. With a crowd of blazes left at one, it set off for the other, 101 blocks off, at 52:25, and 3 minutes later, the crowd gone, was sent back to the first, 77 blocks off by then (fixed: it waits off a crowd at the nearer spawner instead; scenario `blaze-spawner --case crowd --far`, old 0 of 1, new 3 of 3). Walled in 2 blocks from a spawner at 58:28, it got a blaze rod at 60:03, ate all its food in its camp walls, and, sent back for food at 62:58 with nothing left to eat, walled in twice on the way, burned to death at 66:57, some 600 blocks from its portal (fixed: no camp walls kept far from the portal with less food than the way back takes; scenario `blaze-spawner --case open --sword --food 6 --way-back 40`, old 0 of 2, new 2 of 3). Back in the Overworld it made its tools, food and iron armour again; on the bow and arrows stage a chicken jockey killed it at 105:42, the zombie riding the chicken unseen where it was (fixed: a rider is seen where the game shows it; scenario `chicken-jockey`, old 0 of 2, new 3 of 3). The gold helmet was set aside again at 125:08, and it went back through at 125:22. At the spawners again from 133:19, it left a crowd at one at 143:04 and set off for the other, 73 blocks off, and was sent back to the first at 148:19, 88 blocks off by then (the same fix). At 153:11 it went out of its walls twice for a blaze rod 4 blocks off and gave up both walks after 2 s (changed: the reflexes' walks get their whole time; its scenario `rod-far-outside-walls` passes on the code before too, so the fix is not yet shown; not yet in a live run). Sent home for food at 157:11, it walked to 53 blocks from its portal by 167:49, out of food at 4 health, then went 135 blocks back the way it had come in its next call, by all signs along a walk home kept to from the call before (fixed: unit test; not yet in a live run), and from 170:09 to 179:03, 217 to 220 blocks from its portal, nine calls each reached one to four waypoints of the same walk back and then missed (fixed: such a walk is not kept to; unit test `trailWalkEnd`; not yet in a live run). With no gold on (23 gold nuggets in its bag; fixed: they count toward the helmet, nine to an ingot, and it is made in the Nether too; scenario `nugget-helmet`, old 0 of 2, new 5 of 5), at 3.7 health with nothing to eat, 143 blocks from its portal, it stood 64 s in its own tunnel waiting for calm before its next turn, and a piglin came and killed it at 187:30 at (−178, 41, −76) (fixed: no such wait in the Nether with nothing to eat; scenario `nether-starving-calm`, old 0 of 2, new 3 of 3); it was stopped at 188:11. Its pictures, counted on the scene alone, turn one way and straight back at 863 of 22792 pairs (3.8%), with no more than 19 in any minute (the worst in the 47th minute of pictures, in a tunnel on its way to its portal and through it, and the 57th, at the fortress on its walk back from the far spawner, then the 56th and the 153rd, by the spawners), 591 of them with the camera under a roof and 97 in a wood's canopy; recording 87, with the same camera, counted the same way turns back at 1084 of its 26260 (4.1%). |
| 89 | 18/25, 1 death, 582 turns, 493 LLM calls, ended at its 6-hour limit, walking its first fortress over again at about (−519, 49, −17); video kept, not uploaded | A new world, the same terrain as recordings 76 to 88. Wood at 0:41, the crafting table at 0:43, the wooden pickaxe at 0:46, the stone pickaxe at 1:11, a weapon at 1:28, the furnace at 2:03, food at 3:31 (5 LLM calls), torches at 3:57, the bed at 5:42 (3 LLM calls), the iron pickaxe at 11:44 (9 LLM calls) and armour and shield at 20:53 (12 LLM calls). The water bucket came at 43:08 (19 LLM calls): sent to explore from iron level, it climbed into a hill, wore out its pickaxes, and from 26:16 to 33:36, with no wood left for sticks, dug its way up by hand (fixed: since the code of 17 December 08:23 and 08:39; scenarios `iron-deep` and `iron-deep --shaft`, old 0 of 2 each, new 3 of 3 each, and a unit test for the wood; see the notes on the iron stages). The bow and arrows at 52:59 (10 LLM calls), the diamond pickaxe at 73:27 (30 LLM calls), obsidian at 87:49 (17 LLM calls; at y −50 after its diamonds it branch-mined there for a bucket's iron with none showing, fixed: since the code of 17 December 09:22; scenario `iron-deep --low`, old 0 of 2, new 3 of 3), the portal at 88:02 (3 LLM calls), the gold helmet at 97:02 (17 LLM calls), and into the Nether at 100:41 (6 LLM calls). Its search went west, 78 to 109 blocks a call, and saw a fortress at (−588, 50, 24) at 105:18; on its way to a spawner there it killed 4 blazes by 112:40 (one with its sword and arrows, three from its walls) and got no rod. Short of arrows from 113:23, it was sent back through the portal for more, tunnelled and boxed its way off from 4 or 5 blazes and wither skeletons round its walls, and on its way, at 13 health, fought a blaze on a fortress bridge as a wither skeleton came; it died at 120:47 at (−659, 60, 48), slain by the blaze (fixed: since the code of 17 December 10:30; scenario `wither-blaze-bridge`, old 2 of 3, new 5 of 5). Back in the Overworld it waited out a night in a hole, and its armour and shield took from 132:58 to 176:23: the same climbs from iron level to explore wore out its stone pickaxes, and from 150:27 to 162:25 it dug up through a mountain by hand with no wood for sticks (the same fixes). The bow at 188:43, the gold helmet at 200:08, food for the Nether, and through the portal again at 216:28. At the first fortress again by 222:10, it killed a blaze at 228:01; sent home for food at 236:01, it killed another on its way out at 237:26, again with no rod, and on the way it saw two more fortresses far off, at 268:33 and 269:24, and the second, at (−283, 53, −14), took the saved fortress's place (fixed: since the code of 17 December 13:09; unit test; not yet in a live run). Back with food at 286:26, it went to that one, `killBlazes` walked it over and found no spawner, the plan searched 78 to 111 blocks off for another, and the next turn walked back to the one walked over: `killBlazes` found it walked over 23 times between 287:58 and 341:17 (the same fix). At 342:10 a search west came on the first fortress again, and it was walking that over, walled in 13 times in 14 minutes on its own bridge one block wide for a ghast 17 to 64 blocks off that shot no fireball at it, when the 6 hours ran out. Its pictures, counted on the scene alone, turn one way and straight back at 1426 of 43629 pairs (3.3%), with no more than 25 in any minute (the worst in the 121st minute of pictures, as it died on the fortress bridge, and the 208th, fighting a skeleton by a furnace high on a mountain, then the 110th, walled in on a perch by the first fortress, the 122nd, just after its death, and the 325th, fighting piglins by the second fortress), 1001 of them with the camera under a roof and 177 in a wood's canopy; recording 88, with the same camera, counted the same way turns back at 863 of its 22792 (3.8%). |
| 90 | 11/25, 0 deaths, 94 turns, 85 LLM calls, stopped by hand after 46 minutes to start recording 91 with the fixes below; video kept, not uploaded | A new world, the same terrain as recordings 76 to 89. Wood at 0:54, the crafting table at 0:56, the wooden pickaxe at 1:03, the stone pickaxe at 1:25, a weapon at 1:37, the furnace at 1:56, food at 3:14 (4 LLM calls) and torches at 3:55 (2 LLM calls). For the bed it got 2 wool from two sheep, found no more in three more calls and set the bed aside at 8:11. The iron pickaxe at 10:08 (4 LLM calls). Armour and shield took until 28:12 (36 LLM calls), 14 of them in 3 minutes at y 18 under a lake, leaving the iron ore it could see as too deep to dive for (fixed: since the code of 17 December 15:10; scenario `iron-deep --sunk`, old 0 of 2, new 3 of 3; see the notes on the iron stages). The water bucket came at 35:55 (12 LLM calls): it filled it from a pool beside its branch mine at y 18 and was left in a pocket one block across, its way out one block high, with the pool running in over its head through a one-wide gap. Leave-water and surface ran 14 times in 8 minutes, 30 s each, its air down to 13 and back, and the plan's climbs and tunnels out each stopped at once for the water beside it, until at 44:01 a call for arrows, going for gravel, walked it out to dry ground 2 blocks off (fixed: since the code of 17 December 15:10; scenario `side-spill`, old 0 of 2, new 3 of 3; not yet in a live run). It set the bow and arrows aside at 45:05 with no chickens or spiders found, and was on to the diamond pickaxe when it was stopped. Its pictures, counted on the scene alone, turn one way and straight back at 90 of 6057 pairs (1.5%), with no more than 17 in any minute (the worst in the 22nd minute of pictures, running from a zombie and a creeper in its branch mine and then killing the creeper, then the 8th, looking for sheep), 63 of them with the camera under a roof and 21 in a wood's canopy; recording 89, with the same camera, counted the same way turns back at 1426 of its 43629 (3.3%). |

### Results (stage 2)

Measured on the local 26.1 server (seed 12345, Easy) with the scripted provider, so no Claude usage.
Night batches start each run at midnight at a random spot within 2,500 blocks of 0,0, with an empty
inventory and a 30-turn cap; the spots differ from batch to batch, so the batches are not exact
comparisons.

| Run | Stone pickaxe | Deaths | Turns cut short by reflexes |
| --- | --- | --- | --- |
| Reflex scenarios, final code | 22/22 scenarios | | |
| Night, reflexes off (`--no-reflexes`) | 8/10 | 0 (few mobs reached the bot) | none (no reflexes) |
| Night, first reflex version | 8/10 | 1 | 3 of 107 |
| Night, mid-stage (two batches) | 7/10, 8/10 | 4, 4 | 72 of 140, 40 of 128 |
| Night, before the pre-turn wait for prowling mobs | 9/10 | 3 | 58 of 113 |
| Night, with it | 10/10 | 3 | 22 of 88 |
| Night, final code (5 runs) | 4/5 | 0 | 8 of 49 |

The fixes found by these runs are listed in the reflex table and the skill notes above (canopy
placement, the shipwreck dive, mineflayer-pathfinder's empty-path "arrival", a crafting table left up
a tree, the fire flag after death, a flee that couldn't move, fists instead of a pickaxe, polar
bears). Known limits, left for later stages:

- Starts in a frozen ocean or on a treeless coast: random exploring can wander for the whole run
  without finding a tree (the scripted provider always explores randomly; a model picks a direction).
- Bare-handed at night in a crowd of mobs, the bot can still die: spiders are about as fast as a
  sprint and climb, skeletons' knock-back can push it off a ledge, and a witch or an enderman (which
  turns hostile when looked at) can catch it while it runs from something else.
- Hiding needs diggable ground with no water next to it, or blocks to pillar with; on a beach with an
  empty inventory, a hurt bot can only keep running.
