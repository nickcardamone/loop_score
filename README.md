# Loop Score for Strava

Rates how good a loop your run was, from 0 to 100, and adds a line to the activity's description:

> Loop Score 88/100 · Sizable · Efficient · Continuous

It only does this when it finds a loop. Out-and-backs, track workouts, tiny circuits and routes that never close are left alone.

## Set up (Mac)

You need a Strava subscription, which Strava requires for API access.

1. In Terminal, go to this folder and run `./setup.sh`.
2. It asks you to create an app at https://www.strava.com/settings/api. Set "Authorization Callback Domain" to `localhost`, then paste the Client ID and Client Secret.
3. Approve access in the browser. Leave the activity boxes checked.
4. Check the preview. Nothing has been posted yet.
5. Turn it on: `./loopscore start`

| Command | What it does |
|---|---|
| `./loopscore preview` | Shows what it would write on recent runs, without changing anything |
| `./loopscore start` / `stop` | Turns the 15-minute check on or off |
| `./loopscore run` | Checks right now |
| `./loopscore status` | Shows what it did recently |

It only scores runs that start after you connect. It adds to your description and never replaces it. Each run is scored once, so if you delete the line it stays deleted.

If the Mac is asleep, new runs are scored when it wakes, going back up to 14 days.

## Change the scoring

Edit `~/Library/Application Support/LoopScore/app/settings.json`. `weights` uses the same names as the settings copied from the Loop Score explorer. `min_score` under `detect` is the lowest score that still counts as a loop.

## Privacy

Your Strava login is stored on your computer in `~/Library/Application Support/LoopScore/auth.json`. Don't commit or share that file. The macro talks only to Strava.

## Coming change

Strava is moving its API to a new address, available from January 4, 2027. When it does, change `api_base` in `settings.json`.
