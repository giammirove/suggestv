# Suggestv

A TV show tracker that runs entirely in your browser. Keep track of the episodes you've watched, see what's airing next, and discover new shows based on what you like.

**Try it:** https://giammirove.github.io/suggestv/

## Screenshots

<table>
  <tr>
    <td width="33%" valign="top"><img src="screenshots/my-shows.webp" alt="My shows: the next episode to watch for each show"><br><b>My shows</b>: what to watch next for every show you follow.</td>
    <td width="33%" valign="top"><img src="screenshots/upcoming.webp" alt="Upcoming: episodes airing soon"><br><b>Upcoming</b>: new episodes, soonest first.</td>
    <td width="33%" valign="top"><img src="screenshots/discover.webp" alt="Discover: a featured series and personal suggestions"><br><b>Discover</b>: popular series and suggestions based on what you watch.</td>
  </tr>
  <tr>
    <td width="33%" valign="top"><img src="screenshots/show-details.webp" alt="Show details: seasons, progress and similar shows"><br><b>Show details</b>: track seasons and episodes, and find more like it.</td>
    <td width="33%" valign="top"><img src="screenshots/stats.webp" alt="Stats: total watch time and a calendar of watch activity"><br><b>Stats</b>: total watch time and a calendar of your activity.</td>
    <td width="33%"></td>
  </tr>
</table>

<sub>Screenshots use a demo library of real shows from TVmaze.</sub>

## Features

- **My shows**: mark episodes as watched, including rewatches and watch dates.
- **Upcoming**: see the next episodes airing for the shows you follow.
- **Discover**: browse popular series by genre and get "more like this" suggestions for any show.
- **Stats**: see your watch time and history at a glance.
- **Import**: bring your history over from a **TV Time** or **Trakt** export ZIP.
- **Backup and sync**: export and import ZIP backups, or save to your own Google Drive (with optional auto-save) to move your library between devices.
- **Works offline**: installable as a web app. Your library and history keep working without a connection.

## Privacy

There's no account and no server. Your library is stored only in your browser on your device. Google Drive backups go to a hidden app-data folder in *your* Drive (`drive.appdata` scope), which Suggestv can't use to read your other files.

## Run it locally

It's plain HTML, CSS and JavaScript with no build step and nothing to install. Open `index.html` in your browser. For a phone-sized view on desktop, use your browser's responsive design mode.

Google Drive backup is the exception: it only works on a website whose address is registered with the app's Google sign-in, so it won't work from a local file or on a fork until you set up your own client ID in `assets/drive.js`. Everything else works without setup.

## Credits

- Built with [Claude Code](https://claude.com/claude-code), Anthropic's AI coding assistant.
- Show data and artwork from [TVmaze](https://www.tvmaze.com/), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- Discover charts from [Cinemeta](https://v3-cinemeta.strem.io/).
- ZIP handling by [fflate](https://github.com/101arrowz/fflate) (MIT, see `assets/vendor/fflate-LICENSE.txt`).

## License

The Suggestv code is released under the [MIT License](LICENSE). Third-party data and libraries keep their own licenses, listed above.
