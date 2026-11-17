# App run observations (2026-11-17)

Server: `npm run dev`, port 8007, log at `scratch/server.log`. Observed by reading the log, the DB and the code, and by running the face pipeline directly on uploaded photos. Only one face-verification attempt could be seen in the DB. I did not see the HTTP requests.

## Startup

| # | Severity | Issue |
|---|----------|-------|
| S1 | Medium | `objc: Class GNotificationCenterDelegate is implemented in both libgio (Homebrew glib) and sharp-libvips`. The warning itself says this can cause "mysterious crashes". Cause: `sharp` and `canvas` load different glib builds. Dev-machine risk. Check the production Docker image for the same clash. |
| S2 | Low | FCM disabled: no `firebase-service-account.json`. Push can't be tested locally. |
| S3 | Low | OTP is printed in plaintext to the log, and the "WhatsApp OTP Demo" does not really send. This is fine for dev only. Make sure it is off when `NODE_ENV=production`. |

## Face verification

Flow: `POST /profile/face-verification/start`, then `POST /profile/face-verification` with step1, step2 and step3 plus the sessionId.

What works: the three models load in about 0.4s, and `analyzeFace` runs on real uploads. It returned `ok`, `no_face` and `multiple_faces` on three different files.

| # | Severity | Issue | Evidence / fix |
|---|----------|-------|----------------|
| F1 | **High** | **Each face check blocks the whole server for about 12-14s.** Pure-JS TensorFlow (CPU) takes about 3.5s per image. A verify runs 4 detections: 3 frames plus the profile photo. The event loop is blocked for that time, so every other user's request stalls. | Measured 3.4-3.8s per `analyzeFace` call. The log prints "install @tensorflow/tfjs-node". Fix: install `@tensorflow/tfjs-node` (native, roughly 10x faster), or move detection to a worker thread or queue. Also cache the profile photo descriptor. |
| F2 | High | **A session is burned on any failure.** The session is marked `used: true` before any validation. A "no face", "turn further" or bad-pose 422 forces the user to call `/start` again. The latest session in the DB (05:32) is `used: true` with no new verification record, so that attempt failed validation and the session was wasted. | `faceVerification.controller.js` `findOneAndUpdate({used:false}) -> $set used:true` happens first. Fix: consume the session only after the frames pass, or allow N tries per session. |
| F3 | High | **The only saved verification is a false rejection.** For user `6afbddab...`: `front 0.652`, `sides 0.452/0.392`. The two side frames match the front frame well (0.39-0.45), so the live frames are the same person. The front-to-profile distance of 0.652 is just over the 0.6 threshold. That points to a poor or old profile photo, or a threshold that is a little too strict. | Check `profile.images[0]` for this user. Consider a threshold of 0.65 or a fallback that compares against all profile images. Only `images[0]` is used. |
| F4 | Medium | **Profile photo with several faces is rejected.** One uploaded file returned `multiple_faces` and another `no_face` in my direct test. `getFaceDescriptor` uses `detectSingleFace`, which takes the largest face. A profile photo with 2 faces could verify the wrong person. | Reject profile photos with more than one face at upload time. |
| F5 | Medium | **No request or error logging for 4xx.** `error.middlewares.js` logs only 5xx, and there is no morgan or other access log. When a face check fails (422) there is nothing in `server.log`. I could not see why the 05:32 attempt failed. | Add a one-line log of 4xx for `/face-verification`, or enable the commented-out `console.log`s behind a `DEBUG` flag. |
| F6 | Medium | **`isVerified` is used for two things.** The user has `isVerified: true` although the only face check is rejected. A match sets `isVerified: true`, but phone/OTP verification looks like it sets the same flag. If so, clients can't tell the two apart. | Use a separate field, or rely on `profile.faceVerification.isFaceVerified`. |
| F7 | Low | **Two face libraries installed.** `package.json` has both `face-api.js` and `@vladmandic/face-api`. The code imports the old `face-api.js` (unmaintained) but falls back to the vladmandic model path. | Pick one and remove the other. |
| F8 | Low | **Clock/timezone display.** `public/upload` file times (11:32) and DB times (05:32Z) differ only by timezone (UTC+6). This is not a bug, but keep it in mind when reading the logs. | |

## Not checked

- Actual HTTP responses to the app: the log has no request lines.
- Other features (chat, feed, payments, sockets) were not exercised.
- Leftover upload files: `public/upload` holds profile and audit photos only, so frames look cleaned up correctly.
