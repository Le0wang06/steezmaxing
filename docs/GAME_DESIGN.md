# Game design

## The vision

Ride any real mountain on Earth in your browser. Zoom out to a globe, spin it, drop onto a peak, and snowboard or ski down terrain built from real elevation data, leaving your tracks in the snow. Take the freedom of a big open mountain game and the exploration of a virtual globe, and give them the instant start of a browser game: one click to riding, no install.

It's an original game in the snowboarding genre, with its own look, names and art.

## Pillars

1. **Riding feels right.** Carving, speed, air and landings have to be fun on an untextured test slope before anything else matters. The movement is grounded in real snowboard and ski physics, tuned for play.
2. **Real places.** The mountain under you is the real one: its shape, its fall lines, and in time its pistes and lifts.
3. **Smooth and beautiful.** Steady frames first, then light, snow and atmosphere that make a mountain worth riding. Graphics scale down to modest laptops.
4. **Instant.** One click to the snow, a restart in one key, nothing between the player and the slope.

## The core loop

1. Pick a mountain from the list or the globe, or drop a pin anywhere.
2. Choose snowboard or skis, race or free ride.
3. Ride: carve, tuck, jump the kickers, land tricks, make the gates.
4. See the time, score and goals, then ride again or pick another mountain.

[GAMEPLAY.md](GAMEPLAY.md) has every rule and number.

## Where it stands (December 2026)

Built:

- 55 curated mountains on every continent, plus any point on the globe;
- streamed real terrain;
- snowboard and skis, with tracks in the snow;
- races with gates, kickers, tricks, combos, goals and personal bests;
- an autopilot that finishes every curated course;
- keyboard, gamepad and touch;
- three graphics levels.

Not yet: ghost playback, saved clips, pistes and lifts, weather, any online feature.

## Milestone 1: one mountain that's fun to ride

The bar for phase 1:

- one real mountain;
- one snowboarder who looks like a real rider, close up and at chase distance;
- controls that answer the instant you press them;
- downhill movement that feels weighty and fast, where carving, speed and landings behave as they should;
- frames that stay smooth on the reference laptop.

A person who plays should want another run. Multiplayer, accounts and customization wait until then.

## Not now

Multiplayer, accounts, a backend, character customization, monetization. Each has a place in phase 3 or later, and only once milestone 1 is met.

## Judging fun

Automated tests prove that things work. Only people playing can tell whether it's fun. Every phase ends with a recorded human-input run, not just the autopilot, and with the Game Director's own play when a build is online.
