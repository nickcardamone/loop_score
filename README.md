# Loop Score

How good a loop was your run? 0 to 100. Connect Strava once, and each new run with a loop in it gets a line in its description:

> Loop Score 88/100 · Sizable · Efficient · Continuous

- `site/` is the website. GPX files are scored in the browser and never uploaded.
- `netlify/` is the small server part that connects to Strava and scores new uploads.
- `strava/` is a version that runs on your own Mac instead. See `strava/README.md`.
- `loop_score.R` is the original experiment.

## Put it online (Netlify)

1. In Netlify, choose Add new project, then Import an existing project, and pick this repo. `netlify.toml` has the build settings. To use a site you already have, link this repo in its build settings instead; this replaces what is on that site.
2. Create an app at https://www.strava.com/settings/api. This needs a Strava subscription. Set Authorization Callback Domain to the site's address without `https://`, such as `your-site.netlify.app`. Don't put "Strava" in the app's name.
3. In Netlify, under Project configuration, Environment variables, add `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET`. Mark the second as secret. Then redeploy.
4. Open the site and press Connect with Strava. The first connection also sets up Strava's alerts for new runs.
5. A new Strava app connects only you. Raise the limit to 10 people from the same Strava page before inviting friends.

Never commit the Client Secret. If it leaks, make a new one on Strava and update Netlify; everyone then needs to connect again.

Strava is moving its API to a new address in 2027. When it does, set `STRAVA_API` in Netlify to the new address.

## Test

`npm install && npm test` runs the server code against a pretend Strava.

`site/clipper.js` is Clipper 6.4.2 by Angus Johnson, under the Boost Software License.
