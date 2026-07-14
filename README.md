# Splice — video clipper

A small local website that cuts a big video into smaller clips, either as
fixed-length chunks or by manually marking in/out points on a timeline.

Runs entirely on your machine — nothing is uploaded anywhere else.

## Requirements

- [Node.js](https://nodejs.org) v18 or later
- [ffmpeg](https://ffmpeg.org/download.html) installed and available on your PATH
  - Mac: `brew install ffmpeg`
  - Windows: `choco install ffmpeg` (or download a build and add it to PATH)
  - Linux: `sudo apt install ffmpeg`

Check it's installed with:
```
ffmpeg -version
```

## Setup

```bash
cd video-clipper
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

## How it works

1. **Drop or choose a video file.** It's saved to `uploads/` on disk and
   loaded into the built-in player.
2. **Pick a mode:**
   - **Manual clips** — play the video, hit "Mark in" (or press `I`) and
     "Mark out" (`O`) to set a range, then "Add clip". Repeat for as many
     clips as you want, renaming them inline if you like.
   - **Fixed intervals** — set a clip length in seconds and the whole video
     will be sliced into equal pieces.
3. **Export clips.** The server cuts each clip with ffmpeg, zips them up,
   and gives you a download link.

## Notes & limits

- This is built for local/personal use: uploads and job state live in memory
  and on disk, with no auth, so don't expose it to the open internet as-is.
- The upload size limit is set to 5GB in `server.js` (`limits.fileSize`) —
  raise or lower it there if needed.
- Clipping first tries a fast "stream copy" (no re-encoding). If ffmpeg can't
  cut cleanly at that exact point for your video's codec, it automatically
  falls back to re-encoding that clip, which is slower but always works.
- Old files in `uploads/` and `output/` aren't auto-deleted — clear those
  folders occasionally if disk space matters.

## Project structure

```
video-clipper/
  server.js          Express server: upload, ffprobe, ffmpeg clipping, zip
  package.json
  public/
    index.html        UI markup
    style.css          Styling
    app.js             Upload, timeline, marking, export logic
  uploads/             Uploaded source videos (created at runtime)
  output/              Generated clips + zip files (created at runtime)
```
