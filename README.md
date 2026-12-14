# Learner's Permit

A 3D driving practice game for the browser. Drive around a low-poly town under **California traffic law**: if you break a rule, the police pull you over and write you a ticket that explains the law and how to do it right. There's also a DMV-style road test with an examiner.

**Play it:** https://asherhawk-school.github.io/learners-permit/ (needs a keyboard; click the page once so it gets your keys)

Built with TypeScript, Three.js and Vite. All models, textures and sounds are generated in code, so there are no asset files.

## Run it

```bash
npm install
npm run dev
```

Then open http://localhost:5199.

Other scripts:

| Command | What it does |
|---|---|
| `npm run build` | Type-checks, then builds one self-contained `dist/index.html` |
| `npm test` | Runs the law and physics tests (Vitest) |
| `npm run typecheck` | Type-checks only |

## Controls (keyboard, automatic transmission)

| Key | Action |
|---|---|
| W / ↑ | Gas |
| S / ↓ | Brake |
| A D / ← → | Steer |
| X / Z | Shift up / down: P · R · N · D (stop first for P and R) |
| Q / E | Left / right turn signal |
| B | Seatbelt |
| H | Headlights |
| V | Wipers |
| G | Horn |
| Space | Parking brake |
| C | Camera: chase / cockpit / hood |
| Tab (+ A/D) | Look over your shoulder |
| M | Big map |
| Esc | Pause menu |

## Modes

- **Practice:** free drive from any district. A violation brings a patrol car with lights and siren. Signal, pull over to the right, stop and shift to Park; the officer gives you a ticket with the CVC section, what you did, the rule, and points. 4 points suspends your license. Fleeing suspends it at once.
- **DMV Road Test:** starts in the DMV lot with a pre-drive check, then turn-by-turn directions. Any real violation is a critical error (instant fail); more than 15 minor errors also fails.

## The town

Downtown grid (signals, protected lefts, one-way streets, NO TURN ON RED, KEEP CLEAR), residential streets (4-way and 2-way stops, uncontrolled corners, alleys, parked cars), a school zone, an arterial with a center turn lane and bike lanes, a freeway with ramp meters and an HOV lane, a rural highway with passing zones and a railroad crossing, a mountain road with turnouts, roundabouts, a divided expressway with a work zone, and the DMV parking lot.

AI traffic follows lanes and obeys signals, stop-sign arrival order and right-of-way. Pedestrians use crosswalks and walk signals. Special events include school buses with flashing reds, trains, ambulances, and a tow truck on the freeway shoulder (move-over law). Day/night, rain and fog are in Settings.

## Code layout

```
src/
  main.ts        game loop and modes
  core/          input, audio, settings
  world/         map data, road graph, lane locator, signs, scenery
  render/        world meshes
  vehicle/       car physics, car models, cameras, collisions
  traffic/       signals, AI traffic, pedestrians, special events
  law/           California rule table (cvc.ts) and the law engine
  police/        pull-over and ticket flow
  modes/         road test
  env/           time of day and weather
  ui/            HUD, minimap, menus
tests/           law and physics tests on the real map
```

## Note

The rule explanations are learning summaries. Always check the current California Driver's Handbook and Vehicle Code.
