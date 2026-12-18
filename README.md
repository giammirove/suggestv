# Suggestv

A TV show tracker that runs entirely in your browser. Keep track of the episodes you've watched, see what's airing next, and discover new shows based on what you like.

**Try it:** https://giammirove.github.io/suggestv/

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

It's plain HTML, CSS and JavaScript with no build step. Serve the folder with any static file server, for example:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000/. You can also open `mobile-preview.html` for a phone-sized preview on desktop.

Google Drive backup needs an OAuth client that lists your origin as an authorized JavaScript origin, so it won't work on a fork until you set up your own client ID in `assets/drive.js`. Everything else works without setup.

## Credits

- Show data and artwork from [TVmaze](https://www.tvmaze.com/), licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- Discover charts from [Cinemeta](https://v3-cinemeta.strem.io/).
- ZIP handling by [fflate](https://github.com/101arrowz/fflate) (MIT, see `assets/vendor/fflate-LICENSE.txt`).

## License

The Suggestv code is released under the [MIT License](LICENSE). Third-party data and libraries keep their own licenses, listed above.
