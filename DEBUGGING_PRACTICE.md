# Debugging Practice: "Fix a broken app"

Method for every drill (say it out loud in the interview):
1. **Reproduce** the problem (status code, error, logs).
2. **Read the error** first. Don't guess.
3. **Narrow down**: which layer? (request, auth, validation, worker, CRM, Docker)
4. **Fix one thing**, re-test, explain the root cause.

Useful commands: `curl -i` (shows status), `docker logs <container>`, `/stats`, `/messages`, `/mock-crm/contacts`

Reset between drills: `git checkout server.js` (or re-extract the zip).

---

## Drill 1: Webhook returns 401
**Break it:** send `x-webhook-secret: wrong` (or change `SECRET` default in server.js).
**Symptom:** `{"error":"invalid secret"}`, status 401.
**Diagnose:** compare header value vs `process.env.WEBHOOK_SECRET`. In Docker, check you passed `-e WEBHOOK_SECRET=...`; `docker exec app env`.
**Fix:** send the right header / set the env var.
**Say:** 401 = auth failed, not a server bug.

## Drill 2: 400 on POST /leads
**Break it:** `{"name":"Asha"}` (no phone).
**Symptom:** 400 `name and phone are required`.
**Fix:** correct payload. Also note PowerShell/cmd quoting issues produce bad JSON, so check the body first.

## Drill 3: 409 duplicate lead
**Break it:** POST the same phone twice.
**Symptom:** 409 `lead with this phone already exists`.
**Say:** phone is the unique key; 409 = conflict. In Postgres this would be `UNIQUE(phone)`.

## Drill 4: Messages never processed (queue stuck)
**Break it:** in `tick()` change `if (busy) return;` so `busy` is never reset (remove `busy = false;` in `finally`).
**Symptom:** webhook returns 202, but `/stats` shows `processed: 0`, `queued` growing.
**Diagnose:** `/stats` proves the queue isn't draining, so the worker is the problem, not the API.
**Fix:** restore `busy = false` in `finally`. **Root cause:** a lock flag that is never released.

## Drill 5: CRM down -> retries -> dead letter
**Break it:** `POST /mock-crm/outage {"down":true}`, then send a webhook event.
**Symptom:** message not in `/messages`; `/stats` `failed` becomes 1 after ~3 attempts (backoff 1s, 2s).
**Fix:** `POST /mock-crm/outage {"down":false}`. New events succeed.
**Say:** retries use exponential backoff; after 3 tries the job goes to dead letters instead of looping forever. (Gap: dead letters aren't replayed, so mention a DLQ + alarm in production.)

## Drill 6: Wrong CRM API key -> 401 from CRM
**Break it:** run with `-e CRM_API_KEY=x`, but the mock CRM reads the same variable, so to simulate a real mismatch change the `Authorization` header in `syncToCrm`.
**Symptom:** job retries then dead-letters, error `CRM responded 401`.
**Say:** retrying a 401 is pointless. Improve it: only retry 5xx/timeouts, dead-letter 4xx immediately.

## Drill 7: Duplicate events processed twice
**Break it:** comment out `seenEvents.add(eventId)`.
**Symptom:** same `eventId` sent twice gets processed twice; the test "duplicate event is ignored" fails.
**Fix:** restore it. **Say:** webhooks are delivered at-least-once, so idempotency is mandatory.

## Drill 8: Bot gives the wrong answer / always hands off
**Break it:** change `best.score >= 2` to `>= 10`.
**Symptom:** every FAQ question returns the handoff message.
**Diagnose:** test `botReply` with "What time are you open?"; log `best.score`.
**Say:** the threshold trades precision vs recall. Handoff is better than a wrong guess.

## Drill 9: Docker: port already in use
**Symptom:** `port is already allocated`.
**Cause:** `npm start` or an old container is still on 3000.
**Fix:** Ctrl+C the other process, `docker ps`, `docker rm -f <name>`, or map another port `-p 3001:3000`.

## Drill 10: Docker: app works locally, not in container
**Checks:** is `faq.txt` copied (`COPY . .`)? Is `.dockerignore` excluding something needed? `docker logs`. Is the port exposed with `-p`?

## Drill 11: Tests fail with "Cannot find module '../server'"
**Cause:** `api.test.js` is not inside `test/`.
**Fix:** `move api.test.js test\` (Windows) / `mv api.test.js test/` (Mac/Linux).

## Drill 12: CI fails on GitHub
**Common causes:** missing `package-lock.json` (`npm ci` needs it), tests failing, wrong/missing AWS secrets (push step fails with "credentials" error), ECR repo doesn't exist.
**Fix:** read the failed step's log, fix the exact step, re-push.

---

## Quick status-code cheat sheet
200 OK | 201 Created | 202 Accepted (queued) | 204 No Content | 400 bad input | 401 not authenticated | 404 not found | 409 conflict | 500 server bug | 503 dependency down
