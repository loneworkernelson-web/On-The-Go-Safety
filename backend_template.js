/**
 * OTG APPSUITE - MASTER BACKEND %%BACKEND_VERSION%%
 * FIXED: SOS Map URLs, SMS Payloads, and GAS Environment Stability
 *
 * __38_ (session 76, 16 Oct 2026) - F74-1:
 *   - Audit trail: hidden 'Audit' sheet records every col K write, guard skip,
 *     Critical Timing ladder decision, busy reply, doPost error and human/app
 *     edit (see _audit_ and onEdit at the end of this file).
 *   - Critical Timing ladder memory moved to col AA ('Escalation Memory'), keyed
 *     to the due time and claimed BEFORE alerts send. A stray col K write can no
 *     longer reset the ladder; an extended visit (new due time) gets a fresh one.
 *   - Pending sheet writes are flushed before the script lock is released.
 *
 * __39_ (session 77, 16 Oct 2026) - F75-2:
 *   - archiveOldData() now takes the script lock (waits up to 60 s) BEFORE reading the
 *     Visits sheet. Before, it ran without the lock and rewrote the whole sheet from a
 *     snapshot, so an alarm or ladder write landing mid-run could be silently undone.
 *   - It writes the kept rows over the top of Visits first and clears the leftover rows
 *     after (it used to clear the sheet, then write). Visits is never empty, and a failure
 *     part-way cannot wipe the open and recent rows.
 *   - Lock busy: the run is skipped, logged to Audit, and one retry is scheduled for 1 hour
 *     later (archiveOldDataRetry). If the retry also fails, or the run throws, it sets
 *     ARCHIVE_FAILED, emails the health-report recipient, and the daily health email
 *     carries a banner until it has been reported.
 *   - Column K is read with String(), so a non-text cell no longer aborts the archive.
 *
 * __40_ (session 77, 16 Oct 2026) - F76-1:
 *   - handleWorkerPost no longer writes a 'no fix' position ("0,0" or "0.0,0.0", which is what the
 *     worker app sends when it has no GPS) into col O / col P. Before, any such post replaced a real
 *     position already held for the visit. New rows still record whatever the first post carries.
 *
 * __41_ (session 80, 17 Oct 2026) - Layer 2 trigger health:
 *   - Each background job (archiveOldData incl. runs that move 0 rows, sendHealthEmail,
 *     geocodeSiteLocations, sendWeeklySummary, cleanupPrivateSentNotes) records its own last success and
 *     last failure in script properties (JOB_<name>_OK / _FAIL). checkOverdueVisits is NOT tracked this way:
 *     it is watched from outside by Healthchecks.io, and no property is written on the minute run.
 *   - The daily Health email gains a Background Jobs table (judged against JOB_CADENCE) and colours the
 *     'Escalation engine last ran' line (amber over 5 min, red over 10 min).
 *   - runDiagnostics: FAILs a trigger whose handler function does not exist (the orphan generateStats case),
 *     reports job heartbeats and engine age, and the archive note now says monthly.
 *   - TEMPLATE_BUILD stamp: in the ping reply, every Audit note, the Health email footer and diagnostics.
 *   - Critical Timing ladder: two audit-only rows after each step's alerts ('ladder:sends-complete' with the
 *     duration, or 'ladder:send-FAILED' if the send threw). They record evidence only and change no behaviour.
 *
 * __42_ (session 82, 18 Oct 2026) - A4 / F80-1 / F80-2 / A7 / F79-1 (deploy WITH worker __14_):
 *   - B1 (A7): the standard 15/30/45/60 ladder keeps its memory in col AA (as Critical Timing does),
 *     claimed before send. Col K is read only for a legacy row with no col AA entry at all; an entry
 *     for a different due time is a fresh ladder (both ladders). triggerEscalation no longer
 *     overwrites PANIC/SOS/DURESS in col K (alerts, col A and the Notes tag unchanged). The Critical
 *     Timing merge and the busy path treat the ladder as started from col K OR col AA.
 *   - B2: a PIN clear (USER_SAFE_CONFIRMED) on a visit row restores TRAVELLING/ARRIVED and leaves the
 *     row OPEN, so the server still escalates at the due time. Outside a visit it closes the row as
 *     before. Notes get a [PIN CLEAR hh:mm:ss] line. One All Clear per clear (idempotency key).
 *     The All Clear guard decides on the worker's latest row only; an open visit row with no alarm
 *     still records the clear and its due time, without an All Clear.
 *   - B3: col U on an existing row only moves later, so a post queued before an extend or a PIN clear
 *     after due cannot put the ladder back on the old due time.
 *   - B4 (F79-1): handleWorkerPost decides on the worker's latest row only. A routine post (GPS pulse,
 *     plain OVERDUE, LOW BATTERY, WELFARE_OK) arriving after the visit closed with that visit's due time
 *     is Audit only (handleWorkerPost:straggler) - no new row.
 *   - Not changed: handleResolvePost (HQ resolve, Monitor only) still closes the visit - follow-up A4-HQ.
 *
 * __43_ (session 87, 20 Oct 2026) - F86-2 / Decision C / F86-7 / F86-8 / D2 (deploy with worker __19_ - no worker change):
 *   - The script lock is RELEASED BEFORE ALERTS ARE SENT. checkOverdueVisits holds it only to read the sheet, claim col AA
 *     and write col A/K/L; doPost holds it only for the sheet work (photo saves stay inside for now). Alerts, All Clears,
 *     form emails and test alerts are queued and sent after release. Session 86: a phone OVERDUE ALARM waited 9,559 ms of
 *     its 10,000 ms limit while the checker sent step 1. Every send-bearing run writes lockHeld to the Audit.
 *   - Overlap guard: two checker runs never overlap (document lock; a CacheService marker where that is not available).
 *     The checker now waits up to 20 s for the script lock instead of skipping the minute when doPost holds it.
 *   - Missed-send net: col AA claims carry the claim time and get '|SENT' once the alerts have gone. A claim still unsent
 *     3 minutes later (the run died between claim and send, or the send threw) is re-sent ONCE ('|RESEND'). A duplicate
 *     beats a miss. Entries written before __43_ (no claim time) are treated as sent and never re-sent.
 *   - doPost registers the idempotency key after the sends; a failed send replies error so the phone retries. A retry of
 *     an event still being sent by another run gets 'Busy' (INFLIGHT marker), not a second round.
 *   - All Clear waits (up to 20 s, without the lock) while the checker is still sending that worker's ladder alerts, so
 *     contacts never get the All Clear before the alarm it clears.
 *   - Decision C: ntfy goes first (then email, then SMS) in triggerAlerts and the All Clear. The reverse geocode now runs
 *     only inside the SMS step (it is used only there) - it used to delay every alert, ntfy included.
 *   - F86-7: every Audit row from a doPost run carries tpl=<Template Name> and wb=<Worker Build> when the post has them.
 *   - F86-8: a distance of 0 is written to col S (a falsy check skipped it).
 *   - D2: an All Clear for a visit that stays open says the visit is still being monitored (email, SMS, ntfy). An All
 *     Clear that closes the visit keeps the old "No further action is required" wording.
 *   - Not in this build: Forms tab (Decision A), HANDOVER_84 items 2 and 8 -> __44_; Private Notes -> __45_.
 *
 * __44_ (session 90, 20 Oct 2026) - F87-4 / HANDOVER_84 items 2 and 8 / Decision A (F87-3) / F88-5a (no worker change):
 *   - F87-4: the All Clear guard decides "were the contacts alerted?" from what was SENT - col AA holds a ladder step
 *     for the row's current due time, or col K holds PANIC/SOS/DURESS/EMERGENCY, a legacy 'OVERDUE - ' tier, or a
 *     Critical Timing OVERDUE ALARM (bridged to the contacts). A plain OVERDUE pulse or a standard OVERDUE ALARM (the
 *     checker owns standard escalation) is no longer taken as "alerted": the clear is recorded, no All Clear is sent.
 *   - Item 8: OVERDUE, LOW BATTERY and WELFARE_OK never write col K on an existing row (Audit 'handleWorkerPost:k-kept').
 *     LOW BATTERY and WELFARE_OK are kept in Notes with the time, so each one stays reportable.
 *   - Decision A / item 2: MID_VISIT_UPDATE and ON SITE form posts (and PROCEDURES_UPDATED / VEHICLE_CHECK_COMPLETED while
 *     a visit is open) go to a 'Forms' tab, one row per form, and never write the trip row. New col AB 'Visit ID' on every
 *     new Visits row (the creating post's idempotency key, or a generated id) links each form to its visit. A form that
 *     arrives after the visit closed no longer opens a stray Visits row. Form email and the Staff vehicle check unchanged.
 *   - F88-5a: 'doPost:sends' is also written for every alarm-family post (PANIC/SOS/DURESS/EMERGENCY, OVERDUE ALARM,
 *     OVERDUE - tiers, ALARM_GPS_PULSE, USER_SAFE / notifySafety, HQ resolve), whatever the lock time.
 *   - Not in this build: F88-1/F88-2/F88-3 (lock hold) and F89-1/F89-2/F89-3 -> __45_.
 *
 * __45_ (session 91, 20 Oct 2026) - F90-1/2/3, Forms ledger, F89-1 to F89-4, HANDOVER_84 item 9 (no worker change):
 *   - F90-1: the monthly archive widens (and lengthens) Archive before writing, so rows wider than the tab no longer
 *     throw. A new tab from Google is 26 columns; Visits is 28. If Sheets refuses (protected tab) nothing moves, Visits
 *     is untouched and the run is flagged (Audit 'archiveOldData:FIT-FAILED').
 *   - F90-2: Archive and FormsArchive get a header row when the job creates them (Visits row 1 / Forms row 1). An
 *     existing Archive tab whose A1 is a date (data in row 1, never had a header) gets one header row inserted above it,
 *     once (Audit 'archiveOldData:header-added'). Blank header cells are filled from Visits row 1 (e.g. 'Visit ID').
 *   - F90-3: Forms rows older than CONFIG.ARCHIVE_DAYS move to a FormsArchive tab in the same job, under the same lock,
 *     write then trim (Audit 'archiveForms' / 'archiveForms:none'). A Forms failure does not undo the Visits archive.
 *   - Forms ledger: every post that carries report data also writes a Forms row - the departure / completion report
 *     ('closing report') and forms posted with no visit running ('record row'). Visits is written exactly as before, so
 *     Travel Report and Monthly Stats do not change. Note to Self never reaches Forms or Visits. A failed ledger write
 *     never fails the post (Audit 'handleWorkerPost:form-ledger-FAILED').
 *   - F89-1: server tiers 1-3 (standard ladder) reach the primary contact only on every channel; the Staff-sheet ntfy
 *     topic no longer adds the escalation contact. Tier 4 and every Critical Timing step still go to both.
 *   - F89-2: the All Clear goes only to the contacts actually alerted for the current due time (primary only after
 *     tiers 1-3; both after tier 4, Critical Timing, PANIC/SOS/DURESS). HQ resolve follows the same rule and sends no
 *     All Clear when nobody was alerted (Audit 'handleResolvePost:no-alarm').
 *   - F89-3: the standard ladder starts at CONFIG.ESCALATION_MINUTES (the phone's grace period, same Factory field),
 *     then every 15 minutes (Russell, Decision 1 = b). 15 gives the old 15/30/45/60. Unreadable or < 1 -> 15, as the
 *     phone does. Status names (OVERDUE - 15MIN ALERT ...) are unchanged; contacts never see them.
 *   - F89-4: a standard OVERDUE ALARM carrying an earlier due time than the row (overtaken by a PIN clear or extend)
 *     no longer writes col K (Audit 'handleWorkerPost:stale-alarm').
 *   - Item 9 / F83-5: numeric-looking ids (execution id, idempotency key, Visit ID) are written as text.
 *
 * __46_ (session 92, 20 Oct 2026) - R01, R38, R36, R37, R40, R39 (no worker change; ntfy proxy must forward Click
 * and Actions for the R40 buttons - proxy_ntfy__2_.php - otherwise they are simply dropped):
 *   - R01: every standard overdue alert (tiers 1-3) goes to ntfy at 'urgent', as decided in session 73. Tier 4,
 *     Critical Timing, PANIC/SOS/DURESS were already 'urgent'.
 *   - R38: phone numbers. _cleanPhone restores the leading 0 that Sheets drops from a number cell (226000000 was
 *     shown as "+22 6000000" and dialled +226...). Visits rows now store the phone numbers as text.
 *   - R36: overdue alerts say how long overdue the worker is, counted from the due time and worked out at send
 *     time, with the due time in am/pm: ntfy title and first line, email subject and body, SMS. Not on the All Clear.
 *   - R37: standard overdue (tiers 1-4) email steps worded for friends and family as well as managers; tiers 2-3
 *     say when the first alert went; tier 4 says it is the final automatic alert. Labels use plain hyphens.
 *   - R40: ntfy alerts carry Click (tap to call the worker), a "Call worker" button and, when there is a GPS fix,
 *     a "Map" button. Labels are RFC 2047 encoded words (Russell's design choice E); ASCII labels if encoding fails.
 *   - R39: the Forms ledger records "Last known GPS: ..." from the Visits row when the post has no GPS fix (0,0).
 *   - SMS (Decision 4): no emoji in any SMS text (it forced smaller SMS segments).
 *
 * __47_ (session 94, 22 Oct 2026) - R45, R46, R47, R39, R51, Note to Self photo (no worker change):
 *   - R45: DURESS alerts have no tap-to-call (Click) - a stray tap must not ring the worker's phone in front of a
 *     threat. The "Call worker" button stays. ntfy first line and an email step: the call may be overheard; listen
 *     for an agreed code phrase.
 *   - R46: every time people read is local am/pm ("3:16 pm"): Notes tags, All Clear, form email, GPS time, Health
 *     and diagnostics, job lines, travel report sheet. Col A, Forms/Audit first column and Audit notes stay ISO UTC.
 *   - R47: Visits col B is the local date and time as text ("22 Oct 2026, 3:16 pm"), set once at row creation.
 *     New display-only columns: Visits col AC "Last Update (local)" (written with every col A write), Forms
 *     "Received (local)", Audit "Time (local)". Nothing reads them; col A stays the machine timestamp.
 *   - R39: the form / report email shows "Last known GPS (from the visit record)" when the post had no fix.
 *   - R51 (dark window): ladder alerts say when the last position was recorded ("at 7:53 pm (31 min ago)"). A site
 *     visit with no live fix shows the site's stored coordinates (Sites col M), labelled as the site's position,
 *     with a "Site map" button. Trips: "Expected to arrive", "Heading to" (General trip: not given), last known
 *     position and time, or "not reported since the trip started".
 *   - Note to Self: photos and signatures are no longer saved to Drive (they sat there link-shared); the email still
 *     carries them inline.
 *
 * __48_ (session 97, 22 Oct 2026) - R04 worker reminders and the Settings tab (no worker change needed to deploy):
 *   - Settings tab (key / value / note), created by the checker with safe defaults; values already there are never
 *     changed. Keys: WELFARE_CHECKS Off, WELFARE_DEFAULT_MINS 60, WELFARE_GRACE_MINS 2 (these three take effect with
 *     worker __23_ and backend __49_), WORKER_WARNINGS On, WORKER_WARNING_DAILY_CAP 100, WORKER_APP_URL (optional).
 *     Sent to the phone in the sync as meta.settings.
 *   - Worker topic: Staff col J, "otg-" + 24 random characters, made by the backend on request (action workerTopic,
 *     from the app's "Set up phone alerts" screen in worker __23_). Returned in the sync (meta.workerTopic) only to the
 *     phone bound in Staff col E. action workerTopicTest sends one test (urgent) a minute at most.
 *   - Reminders to the worker's own phone (checker): W1 at due - 5 min (all visits and trips, priority high); W2 at
 *     due + (grace - 3) min (not Critical Timing; none when the grace is 3 min or less; urgent). Decided once per due
 *     time and recorded in Visits col Z, claimed before sending; never re-sent; none once the moment is more than
 *     3 min past. Sent after the lock is released and AFTER the contact alerts. No GPS and no contact names.
 *   - HARD RULE: no push to the worker's phone while col K holds an alarm (OVERDUE ALARM, a tier, EMERGENCY, PANIC,
 *     SOS, DURESS) or contacts were alerted for the due time - checked when deciding AND again just before sending.
 *     The test reply never says why it was refused (the phone screen may be seen).
 *   - Budget guard: worker reminders and tests count against WORKER_WARNING_DAILY_CAP a day (Script Properties);
 *     contact alarms are never counted or capped. Audit row when the cap stops reminders; Health email line.
 *   - Contact escalation (tiers, col AA claims, All Clear audience) is unchanged.
 *
 * __49_ (session 99, 23 Oct 2026) - R60: worker reminders only when the phone has gone quiet (no worker change needed):
 *   - New Visits col AF "Last Heard (UTC)": the server time of every accepted phone post that writes the visit row
 *     (any status, with or without a GPS fix - col P only moves with a fix). Written in the doPost lock next to col A.
 *     A failed stamp never fails the post. Cols AD / AE stay free for R03 (welfare checks, backend __50_).
 *   - W1 ("ends in 5 min", due - 5 to due - 2) now ONLY for Critical Timing visits and trips, and only when nothing has
 *     been heard from the phone for more than WORKER_WARN_QUIET_W1_MINS (default 3). Standard visits and trips get no
 *     W1 (the grace period is their buffer).
 *   - W2 ("check in now", due + grace - 3 to due + grace) for standard visits and trips only, as before, and only when
 *     nothing has been heard for more than WORKER_WARN_QUIET_W2_MINS (default 6). 0 = always send (the __48_ rule).
 *   - A phone heard recently is looked at again at every checker run while the 3-minute window is open, so a phone
 *     that goes quiet inside the window still gets the reminder. Nothing is claimed for a "heard" result; col Z gets a
 *     W1h / W2h marker once (one Audit row "phone heard N min ago"). A missing or unreadable stamp = silent (sent).
 *   - The HARD RULE (no push during an alarm, at decision and again at send) is unchanged and beats all of this.
 *   - Old phones are silent before the due time on site visits, so a Critical Timing site visit gets W1 until worker
 *     __23_ adds its liveness heartbeat; a Critical Timing visit shorter than about 6 minutes may get no W1 because its
 *     start post is still recent.
 *   - Settings tab: two new keys added with their defaults (existing values never changed); Health email shows them.
 *   - Contact escalation (tiers, Critical ladder, col AA claims, All Clear audience) is unchanged.
 *
 * __67_ (session S161B, 25 Nov 2026, Opus 5.5 High) - FIVE SMALL FIXES FROM THE S160B REVIEW. Nothing else changed.
 *   - F1 (S160B-F1): the claim reply and its replay carry contactsChecked (the Staff "Contacts Checked" text).
 *   - F2 (S160B-F2): the alarm-refused and visit-refused emails and SYNC_DENIED_MSG no longer advise clearing Staff
 *     column E by hand; they point to a set-up code, or Release for an app older than __40_. Text only.
 *   - F3 (S160B-F3): a claim finds or adds the Staff columns before the code is used; a failure answers busy, code unused.
 *   - F4 (S160B-F4): a claim whose code-store save fails answers busy (no guessing oracle while the store is broken).
 *   - F5 (S160B-F5): the issue dialog names any worker whose code the 30-entry / 8,000-character cap dropped.
 *
 * __66_ (session S158B, 24 Nov 2026, Opus 5.5) - SET UP A PHONE WITH A CODE, ADMIN-SET CONTACTS, THREE ALARM-EMAIL RIDERS.
 *        Design: S155B note sections 4, 13, 14; S156 merge note; S158B design check (Russell: "Agree to all", 24 Nov).
 *   SECTION A (alarm-email riders, HANDOVER_150 9a items 9 to 11):
 *   - S149R-F2: _ancRead_ writes the cleaned retry list back when it drops unreadable entries (one Audit row, not one a run).
 *   - S149R-F1: _ancRunSends_ reads the retry's Visits row again just before the send (read only) and drops it with Audit
 *     retry-dropped if it is no longer the same open alarm. A failed read still sends (a duplicate beats a miss).
 *   - S149B-N7: "One message per alarm." removed from the ALARM NOT CLEARED email (the retry made it untrue). The BE2
 *     position follow-up email keeps it (one follow-up per alarm row is true).
 *   SECTION B (onboarding core):
 *   - Admin menu "Set up a worker's phone with a code": 6 digits, 24 hours, one use, locked after 5 wrong tries, a new code
 *     replaces the old; only a salted hash is kept (Script Property OTG_SETUP_CODES_V1). Staff col E is left alone.
 *   - POST action claimSetup (gate-neutral, under the doPost lock): a right code puts the new phone in Staff col E and
 *     Trusted Phone and returns the worker's saved details; wrong / locked / expired / unknown name answer a short reason
 *     that never says whether the name exists. The same phone may ask again for 30 minutes (replay).
 *   - Twelve Staff columns found by header text and added after the last used column (never by position).
 *   - contactsUpdate also takes the phone's backup of its own and its contacts' details; a blank never clears.
 *   - S155B-F5: registerDevice answers device_denied (not error) when another phone is registered.
 *   SECTION C (admin-set shared contacts):
 *   - Admin menus "Set a contact for workers", "Send a test to a contact", "Stop setting a contact by admin".
 *   - An admin-set slot (its "... Set By Admin" mark on) belongs to the sheet: contactsUpdate and updateStaffStatus skip it.
 *   - Sync field meta.orgContacts, only to the phone in col E when it equals Trusted Phone. Release writes "released" there.
 *   Not changed: the alarm gate logic (GATE_NEUTRAL_ACTIONS gains claimSetup only), handleWorkerPost, the clearing paths,
 *   Audit retention, every existing sync field, ?action=ping.
 *
 * __65_ (session 149B, 20 Nov 2026, Opus 5.5 High) - ONE RETRY OF "ALARM NOT CLEARED" FOR A CONTACT NOT REACHED.
 *        Design: Russell, S148R-D1 (S148R-F1 option (d)); riders S148R-F2 and S148R-F3. Nothing else changed.
 *   - Why a record of its own: BE3 / BE5 fire only while the alarm row is the worker's latest row, and the same post then
 *     appends the new visit row, so no later run ever looks at the old row again.
 *   - Claim before the send: _newVisitBehindAlarm_ (under the doPost lock) adds an entry to Script Property ANC_RETRY_V1 (a
 *     JSON list): the old row number, its Visit ID (col AB), its col C name, owed = the contacts present (name, email or push
 *     topic), due = now + 3 min, and what the message needs (not the whole row). Capped at 8 entries / about 8,000 characters.
 *   - After the send (_sendAlarmBehindVisit_, short lock): the contacts reached (push or email) are no longer owed; the entry
 *     goes when nobody is. The step throws, the short lock is not obtained or the run dies first: the entry stays (a
 *     duplicate beats a miss).
 *   - The retry: the minute checker (the sole escalation authority) reads the list under its lock. For an entry past its due
 *     time it removes the entry (once only), checks the row is still open and still PANIC / SOS / DURESS, matched by row
 *     number, Visit ID AND worker name (rows move when the sheet is sorted or archived), and queues the same message to the
 *     owed contacts only, sent after the lock (push, then email). A row closed, moved or changed: dropped with an Audit row,
 *     nothing sent. Audit alarm-behind-visit:contacts-retry names the channel per contact; a contact still not reached: Audit
 *     only, no second HQ email. Entries over 30 minutes old are dropped (Audit). A corrupt list is reset (Audit), never thrown.
 *   - F2: if the contacts step throws, the HQ email says "The system could not confirm that the contacts were messaged - phone
 *     them yourself."
 *   - F3: the old row's note reads "[NEW VISIT STARTED <time> - this alarm is still open; contacts and HQ being told - see
 *     Audit]" and the BE3 Audit row says "being messaged". The "[NEW VISIT STARTED" prefix (the once-only marker) is unchanged.
 *   - Unchanged: _doPostRoute_ (no new POST action, F119-2), BE1 to BE4, BE6, every alarm-clearing path, the All Clear, the
 *     ladders. No outside lookup: only the ntfy send and MailApp, after the lock (F118-2).
 *
 * __64_ (session 147B, 20 Nov 2026, Opus 5.5 High) - CONTACTS TOLD WHEN A NEW VISIT STARTS BEHIND AN OPEN ALARM, AND THE
 *        SYNC TELLS AN IDLE PHONE ABOUT AN OPEN ALARM IT HAS LOST. Design: Russell, S146-D1 (S146_backend63_review.md Part 4).
 *   - BE5 (S146-D1 option 1, review R1): when BE3 fires (same check, same once-only "[NEW VISIT STARTED ...]" marker), both
 *     contacts of the old alarm row get one "ALARM NOT CLEARED" message: a push to each contact's topic (Staff col H / I, name
 *     ignoring case and spaces), an email when a contact has no topic or the push is not accepted. Priority urgent. DURESS: the
 *     call-may-be-overheard line first, no whole-message tap-to-call. Sent after the lock, BEFORE the HQ email, which gains one
 *     line saying whether the contacts were asked to call (or could not be reached). Audit alarm-behind-visit:contacts names
 *     the channel per contact. Never an All Clear: the server does not know the worker is safe. The old row stays open.
 *   - BE6 (S146-D1 option 2, server half): GET ?action=sync&alarmCheck=1 adds meta.openAlarm = { id: col AB, kind: 'PANIC' or
 *     'DURESS' (SOS reported as PANIC), since: ISO (the col AA start of the repeats, else col A) } when the worker's latest
 *     row (the shared finder, records skipped) is open, has a blank due time (col U) and col K is PANIC / SOS / DURESS; null
 *     otherwise (no open alarm, an in-visit alarm, a blank Visit ID, or the lookup failed - Audit row, never a throw). Only
 *     when alarmCheck=1 is sent: older phones see nothing new. The device gate is unchanged. No new POST action (F119-2).
 *   - Unchanged: BE1 to BE4, every alarm-clearing path, the All Clear, the alarm gate, the checker.
 *
 * __63_ (session 145, 20 Nov 2026, Opus 5.5 High) - NO-VISIT ALARM REPEATS, POSITION FOLLOW-UP, NEW VISIT BEHIND AN ALARM,
 *        ALARM STATE IN THE SYNC. Design: Russell (HANDOVER_145 section 5, S144-D2, S144-D5 to S144-D8).
 *   - BE1 (F144-1): an open alarm row with NO due time (a PANIC / DURESS / SOS raised with no visit running) used to alert the
 *     contacts once (the post) and never again - the checker skipped rows with a blank col U on purpose. It now repeats on the
 *     Critical Timing pattern: the post's own alert is step 1 (claimed in col AA, keyed to the time the post arrived, marked
 *     SENT once the alert has gone), step 2 "SECOND ALERT" at +5 min, step 3 "FINAL NOTICE" at +10 min, both contacts, then
 *     nothing more. Same rules as the Critical Timing ladder: one step per run, claimed before send, re-sent once 3 min after
 *     an unconfirmed claim. Col K is never written (PANIC / DURESS stay). A later alarm post on the row (a DURESS after a
 *     PANIC) alerts at once as before and restarts the repeats from its own time. Stops when the row is closed (PIN clear,
 *     HQ resolve, a hand edit to a non-alarm status) or is no longer the worker's latest row (a new visit - see BE3). An open
 *     alarm row with no repeat memory (open before __63_, or a failed claim) is adopted only if its col A is under 15 minutes
 *     old (repeats then run from the adoption time); an older one is left as before.
 *   - BE2 (S144-D2): when the first real position arrives (a pulse or any post) on an open PANIC / DURESS / SOS row whose alarm
 *     alert went out with no position, ONE follow-up goes to both contacts: a push to each contact's ntfy topic, an email to a
 *     contact with no topic or whose push was not accepted. No SMS. Notes tags record it: "[NO GPS IN ALERT ...]" when an alarm
 *     alert starts with no position, "[GPS SENT TO CONTACTS ...]" when a position has reached them (claimed before send). Also
 *     on an alarm raised during a visit. what3words only through the proxy (_w3wForPush_, F118-2). Sent after the lock.
 *   - BE3 (S144-D7): a new visit (ARRIVED / TRAVELLING) started while the worker's latest row is an open alarm with no due time:
 *     an email to the Health address (+ ADMIN_ALERT_TOPIC push), a "[NEW VISIT STARTED ...]" note on the old row, Audit
 *     handleWorkerPost:new-visit-behind-alarm. The old row is NOT closed; its repeats stop (the checker reads the latest row
 *     only) and the Monitor's Resolve cannot reach it, so the email says to close it by hand. Once per old row.
 *   - BE4 (S144-D8): GET sync takes an optional alarmId (the phone's saved alarm's Visit ID = the outbox key of the post that
 *     made the row). The reply gains meta.alarmState = { id, state }: 'open' (the row is open and col K is an alarm, rank 2+),
 *     'resolved' (closed, or col K no longer an alarm), 'not-found' (no row with that Visit ID for this worker), 'error'. Only
 *     when alarmId is sent; older phones see nothing new. No new POST action (F119-2).
 *   - Unchanged: pulses never write col K; PIN entry is the only phone clearance path; one All Clear per clear (the All Clear
 *     audience reads col K and due-time keyed col AA entries, so the BE1 entries change nothing there); in-visit ladders.
 *
 * __62_ (session 131, 17 Nov 2026, Opus 5.5 high) - BLANK DUE TIME, ORG IN THE PUSH, NOTICE CHECK = HEARD, REAL FIX TIME,
 *        TIGHTER TRAIL ROUTE. Design: Russell (HANDOVER_130 section 6a, S126-D1 option B, S126-D2, S127-D1).
 *   - F125-8: an open visit or trip row whose due time (col U) is BLANK used to be skipped by the overdue checker without a
 *     word. It now gets the same HQ alert as an unreadable due time (email + ADMIN_ALERT_TOPIC, once per row every 6 hours,
 *     Audit checker:due-unreadable "col U is blank"). Only rows whose status is a visit status (DUE_NEEDED_WORDS): an alarm
 *     raised with no visit running, a form or note record, LOW BATTERY and pulses legitimately have no due time.
 *   - F125-7: the "visit not watched" push title names the organisation, as the engine-stopped push does.
 *   - F126-1: the phone's light notice check (GET noticeCheck, every 5 minutes on a visit while the app is visible and not
 *     in an alarm) stamps Visits col AF for the worker's open visit - registered phone only (Staff col E set and matching),
 *     never the master key, never a closed row or one in an alarm state (rank 2+). Short script lock, the row re-checked by
 *     name and Visit ID before the write (the archive deletes rows). The reply gains `heard` (ignored by older phones).
 *     R60 meaning kept: heard = the app is awake and shows its own warnings, so a W1 / W2 / early welfare push can now be held
 *     back on a site visit whose app is open. Welfare and Critical Timing heartbeats are posts and unchanged.
 *   - F126-4: a post's GPS Timestamp is the phone's real fix time when it is ISO text (or ms), not more than 2 minutes ahead and
 *     not older than 24 hours; otherwise it is cleared and the old rule applies (server time on an existing row, the post's
 *     Timestamp on a new row). It is used for col P, the trail point time (the Monitor "Last GPS Fix" line) and the alert
 *     emails ("Last known position at ..."). The locale text older workers send was never trusted and still is not.
 *   - F127-1 fix 3: the ORS trail request adds continue_straight and a snap radius (100 m for breadcrumbs, 350 m - the ORS
 *     default - for the first and last point). If it fails, ONE retry with the old body. The reply gains `ors` (strict or
 *     relaxed); a retry gets an Audit row distance:ors-retry (no coordinates). A mitigation only (the worker check is fix 1).
 *   - Unchanged: alarm gate, alarm clearing paths, ladders and who is alerted, All Clear, Audit retention, the escalation engine
 *     as the only authority for escalation emails. No new POST or GET action.
 *
 * __61_ (session 120, 6 Nov 2026, Opus 5.5 high) - SCHEMA BUILD, CONTACT TOPICS, SITE LOGOS, TRIP TRAIL, RELEASE A PHONE.
 *   - S113-3: new POST action contactsUpdate (worker __31_ posts it on Save). Registered phone or master key only; writes
 *     Staff H / I at once; a blank or malformed topic leaves the stored one unchanged (S120-D9); Audit staff:contacts-*.
 *     Gate-neutral. (An older backend handed this action to the visit logger - F119-2 - so the worker sends it to 61+ only.)
 *   - Company logos: Sites column N "Logo URL", sent in the sync as logoUrl (https only; Drive share links become the
 *     thumbnail link). An older worker ignores the field.
 *   - S114-D1 trip trail: the open trip's recent points are kept in the server's short-term memory (CacheService, by Visit
 *     ID - never in the sheet), cleared when the trip ends, and sent in the Monitor feed as Trail only while the trip is
 *     overdue or an alarm is up.
 *   - S117-D3: admin menu "Release a worker's phone" clears Staff column E (Audit staff:released).
 *   - initWorkbook (admin menu "Set up or repair workbook"): adds missing tabs and blank headers, never renames; reports
 *     Visits headers that differ; P2-3 warning-only protection on Visits, Forms and Audit.
 *   - P2-4: the overdue checker checks the Visits header row every run and tells HQ at once (email + ADMIN_ALERT_TOPIC,
 *     6-hourly) when a column the server reads by position has moved. It never changes what the checker does.
 *   - P2-7: the monthly archive writes phone, date and ID cells back as text (they used to turn into numbers and dates).
 *   - F118-1: the form report email makes every posted value safe for HTML (template, worker, notes, questions, answers).
 *   - Unchanged: alarm gate, row finder, ladders, alert and All Clear wording, what is sent and to whom.
 *
 * __60_ (session 118, 5 Nov 2026, Opus 5.5 high) - SAFE EMAIL TEXT, 3 WORDS IN THE PUSH, ENGINE WATCHER. Design: Russell.
 *   - S3-6: every value that comes from a post (worker name, site, address, notes, status, battery, phone, GPS, contact names,
 *     topic, 3 words) is made safe ONCE for the HTML of the alert email and the All Clear email (_h_). The push, its title,
 *     the SMS and the email subject keep the plain value. GPS put into map links must be a real coordinate pair.
 *   - R78: the 3-word location of the live fix is in the contact push (one message). The backend asks the ntfy proxy, which
 *     gives up on what3words after 3 seconds (proxy_ntfy__3_.php), so the push waits at most about 3 s. Words are kept 6 hours
 *     per spot. No proxy or an older proxy file: no words in the push (never an uncapped wait); the email has them as before.
 *   - S3-7: getDistance, getDistanceWithTrail and getGlobalForms need the worker or master key (ping still needs none).
 *   - S3-8: a JSONP callback must be letters, digits, _ . $ (1-64); unexpected errors reply "Server error" and the detail
 *     goes to the Audit tab (at most once per message every 10 minutes).
 *   - F116-5: checkEngineWatch runs every 5 minutes on its own trigger, which the engine creates by itself (checked hourly).
 *     If the engine has not run for over 10 minutes: an urgent email to the Health address and a push to ADMIN_ALERT_TOPIC,
 *     at most every 6 hours, then one "running again" message. The Monitor feed carries engine { level, ageMin, lastRun }.
 *   - Unchanged: alarm gate, row finder, ladders, All Clear rules and wording, what is sent and to whom.
 *
 * __59_ (session 116, 5 Nov 2026, Opus 5.5 high) - ONE ROW FINDER, ONE NAME, THE GATE ON OPEN VISITS. Design: Russell (S115-D1 to D3).
 *   - P2-8: one shared row finder (_latestRowFor_ / _rfScan_) decides "the worker's latest row" in handleWorkerPost, the gate,
 *     _formRouteFor_, the busy path, HQ Resolve, the All Clear guard, the overdue checker, the Health email, notice
 *     acknowledgements and the broadcast hold: whole sheet; PRE_VISIT and DATA_ENTRY_ONLY records skipped; names compared
 *     ignoring case and outer spaces; newest col A time wins, a tie goes to the later row. Reads only cols A-C and K for the
 *     scan, once per post (reused until a writer invalidates it). Before: last 51 rows / whole sheet / 501, three name rules.
 *   - S115-F1: one name at the door - _cleanInputs_ trims the worker name and, when it matches a Staff name ignoring case and
 *     outer spaces, replaces it with the Staff spelling. "Rusty " can no longer walk round the gate.
 *   - S115-D1 (reverses S112-D5): while the worker's latest row is an OPEN visit (not closed, col U filled) or an alarm, a post
 *     from any phone other than the one in Staff col E may only raise an alarm or report its position (due time ignored).
 *     Departed, Extended, Completed, PIN clear, notifySafety, a new visit and routine posts are refused (saved:false, the amber
 *     strip). With no open visit any phone may start one. S115-D2: one HQ email per refused open-visit row every 6 hours.
 *   - P2-9: HQ Resolve acts on the latest row only (no walking back to an older alarm row).
 *   - P2-6: a visit start whose key is already the worker's Visit ID (col AB) is a duplicate - no second row.
 *   - S112-2 / S115-F3: an empty Staff col E is filled by a post only when the worker had no open visit or alarm when it arrived
 *     (keeps offline first-time setup working); Staff H and I (contact push topics) are written only by the registered phone or
 *     the master key. Registration and every fill write an Audit row.
 *   - S3-3: sync and noticeCheck answer device_denied to a phone that is not the one in Staff col E (empty col E allowed; the
 *     master key never refused). The worker app already shows "DEVICE NOT AUTHORISED" for this reply.
 *   - P2-5: an open visit whose due time cannot be read alerts HQ at once (Health email address, plus a push to the new Settings
 *     key ADMIN_ALERT_TOPIC when filled), once per row every 6 hours; still reported in the daily Health email as before.
 *   - Unchanged: raises always accepted; refusals reply success with saved:false; a gate error lets the post through; the
 *     master key is never gated; ladders, All Clear wording, the Monitor feed (it picks its own latest from 501 rows).
 *
 * __58_ (session 112, 3 Nov 2026, Opus 5.5 high) - THE ALARM GATE (S3-2) AND INPUT CHECKS (S3-1, S3-5). Design: Russell.
 *   - S3-2: HQ Resolve (action=resolve) needs the master key (the Monitor always sends it). Refused with the worker key.
 *   - S3-2: while the worker's latest visit row is in alarm (col K rank 2+), a post from any phone other than the one in Staff
 *     col E may only RAISE an alarm or report its position (ALARM_GPS_PULSE); its due time is ignored. Everything else
 *     (notifySafety, PIN clear, Departed, Extended, Completed, a new visit, I'm OK, routine posts) is refused. No phone in
 *     col E = refused too (re-register first). A refusal replies success with saved:false (an error reply would jam the
 *     phone's alarm queue and block its later alarms), writes an Audit row (alarm-gate:refused) and sends one email per alarm
 *     visit row (at most every 6 hours) to HEALTH_EMAIL or the script owner. Outside an alarm nothing changes.
 *   - S3-1: Last Known GPS must be two numbers ("lat,lng"), otherwise it is recorded as 0,0 (no fix). A worker name with
 *     characters a name does not use (or over 60 characters) is cleaned unless it exactly matches a Staff name. Never refused.
 *   - S3-5: text written to the sheet that starts with = + - @ (tab, return) is stored as text (_cell_), on the Visits, Forms,
 *     Audit, Staff, Notices, procedures history and SMS Log writes and in the monthly archive rewrite. GPS pairs and plain
 *     numbers unchanged.
 *   - Unchanged: every post from the registered phone, every post outside an alarm, raises, the ladders, All Clear wording,
 *     the Monitor feed, the sync, Settings keys.
 *
 * __57_ (session 108, 30 Oct 2026, Sonnet 5.5 high) - THE LIGHT NOTICE CHECK (Russell: "the cheap A and the cheaper B"):
 *   - New GET action 'noticeCheck' (master or worker key, like the sync): answers { status, ids, build } where ids are the
 *     ids of the Active notices this worker may see, newest first, at most 10 - exactly the ids the sync puts in
 *     meta.noticeHistory, but ids only (a few hundred bytes, and only the Staff and Notices tabs are read).
 *   - Worker __29_ asks it every 5 minutes while a visit is open and when the dim screen is woken, and does a full sync only
 *     when the answer differs from the notices it already holds (a phone left open never heard about a Normal notice before).
 *   - Read only: no Audit row, no stamp, no write. The gate is the sync's own ("Access Denied." for an unknown or Inactive worker).
 *   - Unchanged: getSyncData, the broadcast and its push, the ladders, the alarms, the Monitor feed, Settings keys.
 *
 * __56_ (session 107, 30 Oct 2026, Sonnet 5.5 high) - R75 follow-ups after Russell's device test of __55_ / Monitor __15_:
 *   - The broadcast push now ends "Open the safety app and slide Acknowledge. Can't see it? Close the app fully, then open it
 *     again." (the worker app only fetches notices when it starts until worker __28_ adds the foreground sync, F107-2).
 *   - A broadcast target can now be ONE WORKER (an active Staff name, any case) as well as ALL or a group. The sync already
 *     matched names, so the in-app notice and the push still reach the same people. Unknown names are refused. A name that is
 *     also a group means the group (and, as the sync always did, a worker of that exact name); a name with a comma cannot be
 *     targeted one by one.
 *   - Monitor feed (doGet, master key): + 'staff' [{name, alerts}] for the Send to list (alerts = has a phone-alert topic;
 *     the topic is never sent), and each Visits row gets 'Site Contact Name' / 'Site Contact Phone' from the Sites tab
 *     (cols F, G) when the site is found, matched exactly like 'Site GPS'.
 *   - Unchanged: the hold-back rule, duplicate guard, key rule, reminders, ladders, contact alerts, the sync.
 *
 * __55_ (session 107, 29 Oct 2026, Opus) - R75: URGENT BROADCAST BY NTFY (design claude/S107_R75_design.md, D1-D4 agreed):
 *   - F107-1 (security): action 'broadcast' now needs the MASTER key. Before, the worker key (in every worker app's
 *     config.json) was accepted too. The worker app never sends 'broadcast'.
 *   - URGENT and EMERGENCY broadcasts are also pushed to each targeted worker's own topic (Staff col J): EMERGENCY = ntfy
 *     urgent ("Max priority"), URGENT = ntfy high. NORMAL stays in the app only, as before.
 *   - New 'target' field: ALL (default, and what an older Monitor sends) or one group from Staff col D; anything else is
 *     refused. Written to Notices col H (was always ALL). The push uses _targetMatch_, the same rule the sync uses
 *     (getSyncData's own copy now calls it), so the push and the in-app notice reach the same people.
 *   - D1 hard rule: no push to a worker whose latest visit is open with DURESS, PANIC or SOS (worker-raised; maybe covert).
 *     Overdue and missed-welfare alarms DO get it. Audit broadcast:held.
 *   - Not counted against WORKER_WARNING_DAILY_CAP and never blocked by it. F107-7: the same priority, target and text
 *     within 2 min is refused (a double click would push twice to every phone).
 *   - Sends run after the script lock is released, one retry each; Notices col J "Pushed" (new) gets the result, e.g.
 *     "pushed 7 of 9 | held back (in an alarm): Ann (DURESS) | no phone alerts: Bob". Audit broadcast:* rows.
 *   - Monitor feed (doGet, master key, no action): adds 'groups' (Staff col D) and 'notices' (last 10, with pushed and
 *     acknowledged). getDashboardData itself is unchanged; an older Monitor ignores the new fields.
 *   - F107-6: the visit Notes line after a notice ack names the notice ID and priority (it showed the date before).
 *   - Unchanged: worker reminders (W1, W2, W3, W3e), the ladders, contact alerts, the sync's notice list, Settings keys.
 *
 * __54_ (session 106, 29 Oct 2026, Opus) - R73: an EARLY welfare push (W3e) for a locked phone. Needs worker __26_ for the
 * welfare heartbeat; with an older worker it still works, but an awake phone is not "heard" so it gets the push as well:
 *   - Before each server welfare check (Visits col AD), from the check time minus the lead time (one-third of the interval,
 *     at most 5 min) to 30 s before it, the checker may push "Welfare check in N min - open the app and tap Check in now"
 *     (priority high) to the worker's own topic (Staff col J). The phone does the same with a quiet vibration.
 *   - Sent ONLY when the phone has gone quiet: nothing heard (col AF) for more than WORKER_WARN_QUIET_W1_MINS (default 3),
 *     like R60's W1. Worker __26_ sends a location-free heartbeat (ALARM_GPS_PULSE, 0,0 - already accepted on any open
 *     row: col AF stamped, col K never written) every 2 min from about 10 min before each check, so an awake phone is
 *     heard and gets no push; a locked phone falls silent and gets it. Heard = held back and NOT claimed (looked at again
 *     each minute; one "Eh" marker and Audit row per check time).
 *   - Decided once per check time in col AE: E (claimed before the send) or Ex (not sent: hard rule or daily cap). Same hard
 *     rule (never during an alarm, checked again at send time), same daily cap, same WORKER_WARNINGS switch, as W1-W3.
 *   - "Check in now" moves col AD, so the early push and the W3 push for the old check are dropped (at send time too).
 *   - Unchanged: W3 at the check time (urgent), the miss, the ladders, col AA, contact alerts, Settings keys (none added).
 *
 * __53_ (session 103, 27 Oct 2026, Opus) - HQ resolve: the supervisor says whether the worker has left (needs Monitor __14_ to
 * offer the choice; an older Monitor sends no choice and gets the old behaviour). No worker change needed:
 *   - "Resolve Outcome" = LEFT: as before - the alarm row is closed with the status the Monitor sent (USER_SAFE - HQ RESOLVED).
 *   - "Resolve Outcome" = ONSITE (+ "Extend Minutes", 5-240, default 10): like a PIN clear - col K back to ARRIVED (TRAVELLING
 *     for a trip), the row stays OPEN, col U = the later of the current due time and now + the minutes (only ever later, as B3),
 *     a running missed-welfare escalation ends and the next welfare time is set (as a PIN clear). A new due time = a fresh
 *     ladder, so the contacts are alerted again if the worker neither extends nor departs. The All Clear says the visit is
 *     still being monitored. Only on the worker's LATEST row, and only when that row has a readable due time; otherwise the
 *     row is closed as LEFT and the Audit says why (handleResolvePost:onsite-closed).
 *   - No choice sent (Monitor __13_ or older): unchanged - the row is closed.
 *   - F103-1: when no alarm row is found (e.g. the worker's PIN clear landed first), the old fallback appended a new row. That
 *     row became the worker's latest, so an OPEN visit stopped being checked (no more overdue alerts). Now, when the latest row
 *     is an open visit (readable due time, not closed), nothing is appended and no All Clear is sent
 *     (handleResolvePost:open-visit-kept). Otherwise the record row is appended as before.
 *   - A row showing SOS or WELFARE_MISSED (the welfare fallback) can now be resolved; before, only EMERGENCY / PANIC / DURESS /
 *     OVERDUE rows were found.
 *
 * __52_ (session 103, 27 Oct 2026) - Monitor feed only (getDashboardData); the alarm path, the ladders, every write and every
 * Visits column are untouched, and no worker change is needed:
 *   - New "Last Heard" (Visits col AF, UTC ISO text, '' when missing or unreadable) so the Monitor can show when the phone was
 *     last heard whatever the status. New "Visit ID" (col AB). New serverNow (ISO) so the Monitor can age things by the
 *     server's clock instead of the supervisor's PC clock.
 *   - "Site GPS" now matches like _siteCoords_ (the Visits row holds "Company - Site" when the site has a company, so both forms
 *     are matched; the first Sites row that matches decides; a missing, FAILED, 0,0 or out-of-range position gives no pin).
 *     Before, only the bare Site Name matched, so a company site got no pin.
 *   - The payload is trimmed to what the Monitor draws or phones: Date, GPS Timestamp, Photo 1-4, Distance, Visit Report Data,
 *     Signature and the Staff WOFExpiry (nothing on the Monitor reads them) are no longer sent. Faster polling, and photo links
 *     and signatures no longer travel to every supervisor screen every 10 seconds.
 *
 * __51_ (session 102, 27 Oct 2026) - R55 Travel Report distance method, R63 site-safety upload fix (F101-2), R66(a) Settings note
 * (no worker change needed to deploy; the alarm path, the ladders and every Visits column are untouched):
 *   - R55: the Travel Report gets a "Distance method" column after "Total km" (plain words for the worker app's _distMethod:
 *     road route along the GPS trail / straight lines along the trail / road route start to end / straight line start to end /
 *     not measured, with "raised to the minimum worked out from speed" when the app applied its speed floor) and a note under
 *     the totals. Keys beginning with "_" (diagnostics such as _distBreadcrumbs) are no longer taken as the distance and are
 *     never listed as extra columns - before, a trip with no km field could report its breadcrumb count as kilometres.
 *   - R63: updateSiteEmergencyProcedures() was never matching (it read siteName / companyName / photos[], which the worker app
 *     never sends), so an uploaded site-safety photo stayed in the form record and Sites col J stayed empty. It now finds the
 *     site from siteName, else the form's Site Name / Company Name fields, else Location Name ("Company - Site"); the FIRST
 *     source that names a site is the only one used. Photos are the Photo 1-4 fields, saved to Drive. A new upload REPLACES the
 *     site's procedures, but the old links are archived FIRST in the append-only "Procedures History" tab (a failed archive,
 *     no photo, a failed photo, no match or an ambiguous site name stops the replace; the old cell is never blanked). Every
 *     refusal is an Audit row (procedures:*) and the form is still saved. A duplicate delivery (same idempotency key) does not
 *     save photos or archive twice. Drive photos are never deleted.
 *   - R66(a): the WORKER_APP_URL Settings note says to leave it blank unless tested on the workers' phones, and to include
 *     index.html if used (new Settings tabs only - an existing note is never changed).
 *   - F102-1 (welfare, Opus): an EXTENDED post restarts a welfare check whose time had already passed (next = now +
 *     interval). Before, a check skipped because it fell at or after the old due time became "due and missed" the moment
 *     the worker extended, and the main contact got "WELFARE CHECK NOT ANSWERED" straight away. A running missed-check
 *     escalation is not ended by an extend (R64 item 10). Audit welfare:restarted / welfare:extend-FAILED.
 *   - The phone sync carries meta.backendBuild (this file's build), so worker __24_ posts WELFARE_MISSED only to a backend
 *     that knows it (__51_+) and an old phone-style OVERDUE ALARM otherwise (which __50_ treats as a missed welfare check).
 *   - R55 phase 2: when worker __24_'s _distCalcKm (the distance the app calculated) differs from the reported km, the
 *     Distance method column adds "- edited by the worker (app calculated 12.4 km)".
 *
 * __50_ (session 101, 26 Oct 2026) - R03 server-side welfare checks, R62 Audit retention (no worker change needed to deploy;
 * worker __24_ is the phone side - until then only an old phone's own missed-check post can start a welfare escalation):
 *   - Settings WELFARE_CHECKS On + a visit start (ARRIVED, never a trip - D-TRIP) carrying "Welfare Interval": Visits col AD
 *     "Welfare Due" = "<next welfare time ISO>|<minutes>". A WELFARE_OK or a PIN clear moves it to now + interval.
 *   - Checker: at the welfare time, one urgent push to the worker's own phone (needs phone alerts set up; hard rule, daily
 *     cap). Not answered by the end of WELFARE_GRACE_MINS (D-MARGIN, no extra margin): the visit is overdue from that moment
 *     (D-ESC option (c)) - the existing ladder runs from an effective due time (standard: tier 1 now, then +15/+30/+45,
 *     tier 4 to both; Critical Timing: both contacts now, repeat +5, final +10). Col AE "Welfare Memory" =
 *     "<welfare time ISO>|<P,Px,M>|<effective due ISO>|<written ISO>"; col AA claims are keyed to the effective due.
 *   - Phone status WELFARE_MISSED (worker __24_), or an old phone's OVERDUE ALARM before the due time while welfare checks
 *     are On: the same escalation, started at once from doPost (claimed in col AA, so the checker never sends it twice).
 *   - WELFARE_OK after contacts were alerted = a clear: All Clear to whoever was alerted (visit still monitored), col K back
 *     to ARRIVED, next welfare time set. Never while col K holds DURESS / PANIC / SOS (no welfare escalation or push then).
 *   - _alertAudience_ (All Clear, hard rule) also accepts a col AA entry keyed to the welfare effective due time.
 *   - Alert wording for a welfare escalation: "did not answer a welfare check at 2:00 pm" (not "was due to check out").
 *   - R62: the Audit tab keeps AUDIT_KEEP_DAYS (7) days or AUDIT_MAX_ROWS (10,000) rows, whichever limit is hit first
 *     (Settings tab). Trimmed daily by sendHealthEmail BEFORE the email, as its own step (a failed email cannot skip it).
 *   - Contact escalation for a visit with no welfare checks is unchanged.
 *
 * DEPLOY CHECKLIST(every deployment): Deploy > Manage deployments > New version. Then open the Apps Script
 * editor, run ONE function from each installed trigger by hand (accept any permission prompt), and confirm
 * the Triggers list shows no failures.
 */

const CONFIG = {
  VERSION: "%%BACKEND_VERSION%%", // Injected by Factory at build time
  MASTER_KEY: "%%SECRET_KEY%%", 
  WORKER_KEY: "%%WORKER_KEY%%", 
  ORS_API_KEY: "%%ORS_API_KEY%%", 
  GEMINI_API_KEY: "%%GEMINI_API_KEY%%", 
  SMS_PROVIDER:       "%%SMS_PROVIDER%%",        // "twilio" | "burst" | "textbelt" | "none"
  TWILIO_ACCOUNT_SID: "%%TWILIO_ACCOUNT_SID%%",  // Twilio: NZ, UK, Canada
  TWILIO_AUTH_TOKEN:  "%%TWILIO_AUTH_TOKEN%%",
  TWILIO_FROM:        "%%TWILIO_FROM%%",           // E.164 number or verified sender ID
  BURST_API_KEY:      "%%BURST_API_KEY%%",         // Burst SMS: Australia
  BURST_API_SECRET:   "%%BURST_API_SECRET%%",
  BURST_FROM:         "%%BURST_FROM%%",            // Up to 11 char sender ID or phone
  TEXTBELT_API_KEY:   "%%TEXTBELT_API_KEY%%",      // Textbelt: US
  PHOTOS_FOLDER_ID: "%%PHOTOS_FOLDER_ID%%", 
  REPORT_TEMPLATE_ID: "",   
  ORG_NAME: "%%ORGANISATION_NAME%%",
  TIMEZONE: "%%TIMEZONE%%", 
  ARCHIVE_DAYS: 30,
  ESCALATION_MINUTES: %%ESCALATION_MINUTES%%,
  ENABLE_REDACTION: %%ENABLE_REDACTION%%,
  VEHICLE_TERM: "%%VEHICLE_TERM%%",
  COUNTRY_CODE: "%%COUNTRY_PREFIX%%", 
  LOCALE: "%%LOCALE%%",
  HEALTH_EMAIL: "%%HEALTH_EMAIL%%",   // Optional: override recipient for daily health email. Leave blank to use script owner.
  HEALTHCHECK_URL: "%%HEALTHCHECK_URL%%",  // Optional: Healthchecks.io ping URL. Pinged after each successful checkOverdueVisits() run.
  NTFY_SERVER: "%%NTFY_SERVER%%",      // ntfy push notification server. Defaults to https://ntfy.sh (hosted). Replace with self-hosted URL for higher privacy.
  NTFY_PROXY_URL:    "%%NTFY_PROXY_URL%%",     // Optional: URL of your PHP ntfy proxy script. Set if trigger-path ntfy pushes are blocked (see IT Advisor Overview §6.5).
  NTFY_PROXY_SECRET: "%%NTFY_PROXY_SECRET%%",  // Optional: shared secret matching PROXY_SECRET in proxy_ntfy.php. Must match exactly.
  W3W_API_KEY: "%%W3W_API_KEY%%"       // Optional: what3words API key. Free for registered charities — see what3words.com/select-plan. Leave blank to disable.
};

// Cached ORS API version — resolved lazily on first use by getOrsVersion_().
// Avoids re-probing on every routing call within the same execution.
let _orsVersion = null;

// __38_ (F74-1): audit trail + Critical Timing ladder memory. Helpers at end of file.
const AUDIT_SHEET_NAME   = 'Audit';
const AUDIT_MAX_ROWS     = 10000;  // __50_ (R62): default only - the Settings tab (AUDIT_MAX_ROWS, AUDIT_KEEP_DAYS) decides
const LADDER_MEM_COL     = 27;     // col AA. Col Z holds the worker reminders (__48_, WARN_COL).
const LADDER_MEM_HEADER  = 'Escalation Memory';
const LADDER_STATUSES    = ['EMERGENCY - CRITICAL TIMING BREACH',
                            'EMERGENCY - CRITICAL TIMING REPEAT',
                            'EMERGENCY - CRITICAL TIMING FINAL NOTICE'];
const LADDER_STEP_LABELS = ['BREACH', 'REPEAT', 'FINAL NOTICE'];
// __42_ (B1, A7): the standard 15/30/45/60 ladder keeps its memory in col AA too (same format).
const LADDER_STD_STATUSES = ['OVERDUE - 15MIN ALERT', 'OVERDUE - 30MIN ALERT',
                             'OVERDUE - 45MIN ALERT', 'EMERGENCY - 60MIN BREACH'];
const LADDER_STD_LABELS   = ['15MIN', '30MIN', '45MIN', '60MIN'];
const STRAGGLER_STATUSES  = ['ALARM_GPS_PULSE', 'OVERDUE', 'LOW BATTERY', 'WELFARE_OK']; // __42_ B4 (exact match)
// __44_ (HANDOVER_84 item 8): routine statuses never write col K on an existing row (exact match). The ones in
// ROUTINE_NOTE_TAG are written to Notes with the time instead, so every welfare check / low battery stays reportable.
const ROUTINE_NO_K_STATUSES = ['OVERDUE', 'LOW BATTERY', 'WELFARE_OK'];
const ROUTINE_NOTE_TAG      = ['LOW BATTERY', 'WELFARE_OK'];
// __44_ (Decision A, HANDOVER_84 item 2): form records go to the Forms tab and never write the trip row.
const FORM_ALWAYS_STATUSES  = ['MID_VISIT_UPDATE', 'ON SITE'];                     // always a form record
const FORM_IF_OPEN_STATUSES = ['PROCEDURES_UPDATED', 'VEHICLE_CHECK_COMPLETED'];   // a form record only while a visit is open
const FORMS_SHEET_NAME      = 'Forms';
// __45_ (F90-2/F90-3): one header list for the Forms tab and its archive.
const FORMS_HEADERS         = ['Received (UTC)', 'Worker', 'Template', 'Status', 'Visit ID', 'Visits Row (at receipt)', 'Visit Link',
                               'Form Data', 'Notes', 'Distance (km)', 'Signature', 'Photo 1', 'Photo 2', 'Photo 3', 'Photo 4',
                               'Last Known GPS', 'Idempotency Key', 'Worker Build', 'Received (local)'];   // __47_ (R47)
const FORMS_ARCHIVE_SHEET_NAME = 'FormsArchive';
const VISIT_ID_COL          = 28;            // col AB (Z reserved, AA ladder memory)
const VISIT_ID_HEADER       = 'Visit ID';
// __47_ (R47): display-only local-time columns. Nothing reads them back.
const LOCAL_UPDATE_COL      = 29;            // Visits col AC
const LOCAL_UPDATE_HEADER   = 'Last Update (local)';
const AUDIT_LOCAL_HEADER    = 'Time (local)';  // Audit col K
let _LOCAL_HDR_DONE = {};        // per execution: header cells already checked
let _AUDIT_EXEC = null;          // short id shared by every audit row from one execution
let _AUDIT_LOCKWAIT_MS = null;   // doPost only: how long it waited for the script lock
// __48_ (session 97, R04 / R33): worker reminders, Settings tab, worker topic. Helpers at the end of the file.
const WARN_COL            = 26;    // Visits col Z "Worker Warnings": "<due ISO>|W1,W2|<claim ISO>" (W1x / W2x = skipped,
                                   // W1h / W2h = __49_: held back once because the phone was heard - not a decision)
const WARN_HEADER         = 'Worker Warnings';
const WORKER_TOPIC_COL    = 10;    // Staff col J: the worker's own ntfy topic (made by the backend, on request)
const WORKER_TOPIC_HEADER = 'Worker Alert Topic';
const SETTINGS_SHEET_NAME = 'Settings';
const SETTINGS_DEFAULTS   = [      // [key, default value, note] - added to the Settings tab when missing, never changed
    ['WELFARE_CHECKS', 'Off', 'On or Off. Periodic "Are you OK?" checks during site visits, escalated by the server if missed (backend __50_; the phone side is worker __24_).'],
    ['WELFARE_DEFAULT_MINS', 60, 'Minutes between welfare checks when the site has no risk level (5 to 240). Used by worker __24_.'],
    ['WELFARE_GRACE_MINS', 2, 'Minutes the worker has to answer a welfare check (1 to 10). The server alerts contacts when it runs out (backend __50_).'],
    ['WORKER_WARNINGS', 'On', 'On or Off. Reminders to the worker\'s own phone, only when the phone has gone quiet: 5 min before a Critical Timing visit or trip is due, and 3 min before contacts are alerted on a standard one. Only for workers who set up phone alerts in the app.'],
    ['WORKER_WARNING_DAILY_CAP', 100, 'Most worker reminders sent in one day (0 to 5000). Contact alarms are never limited. Protects the ntfy message allowance.'],
    ['WORKER_APP_URL', '', 'Optional - leave blank unless you have tested it on your workers\' phones. If used: the full address of the worker app including index.html (https://.../index.html). Tapping a reminder then tries to open the app, but some phones open a browser copy instead.'],
    ['WORKER_WARN_QUIET_W1_MINS', 3, 'Critical Timing visits and trips: the "ends in 5 min" reminder goes only if nothing has been heard from the phone for more than this many minutes (0 to 30; 0 = always send).'],
    ['WORKER_WARN_QUIET_W2_MINS', 6, 'Standard visits and trips: the "check in now" reminder goes only if nothing has been heard from the phone for more than this many minutes (0 to 30; 0 = always send).'],
    ['AUDIT_KEEP_DAYS', 7, 'Days of Audit rows kept (1 to 90). The Audit tab is a debugging trail - Visits and Forms are the permanent records. Trimmed daily before the Health email.'],
    ['AUDIT_MAX_ROWS', 10000, 'Most Audit rows kept (1000 to 50000). Older rows beyond AUDIT_KEEP_DAYS or beyond this number - whichever limit is reached first - are removed daily.'],
    ['ADMIN_ALERT_TOPIC', '', 'Optional. An ntfy topic for the System Administrator (letters, digits, - and _). Problems that stop the server watching a visit - for example an unreadable due time, or the escalation engine stopping (__60_) - are pushed here as well as emailed. Blank = email only (backend __59_).'],
    ['ADMIN_CONTACT_NAME', '', 'Optional. Your administrator\'s name, shown to workers in Help and support (backend __71_). Blank = not shown.'],
    ['ADMIN_CONTACT_EMAIL', '', 'Optional. The administrator\'s email address, shown to workers in Help and support (backend __71_).'],
    ['ADMIN_CONTACT_PHONE', '', 'Optional. The administrator\'s phone number, shown to workers in Help and support. Type a \' first so Sheets keeps the leading 0 or + (backend __71_).']
];
const WARN_TEST_BUSY_MSG  = 'Test not sent - please try again in a minute.';
// __49_ (session 99, R60): when the server last heard from the phone on this visit row. Cols AD / AE are R03's.
const LAST_HEARD_COL      = 32;    // Visits col AF "Last Heard (UTC)" (ISO), written by every accepted post to the row
const LAST_HEARD_HEADER   = 'Last Heard (UTC)';
// __50_ (session 101, R03): server-side welfare checks. Helpers at the end of the file.
const WELFARE_DUE_COL     = 30;    // Visits col AD "Welfare Due": "<next welfare time ISO>|<interval minutes>"
const WELFARE_EARLY_MAX_MINS = 5;      // __54_ (R73): early welfare push lead time = interval / 3, at most this many minutes
const WELFARE_EARLY_END_MS   = 30000;  // __54_ (R73): the early push window closes 30 s before the check time
const WELFARE_DUE_HEADER  = 'Welfare Due';
const WELFARE_MEM_COL     = 31;    // Visits col AE "Welfare Memory": "<welfare time ISO>|<P,Px,M>|<effective due ISO>|<written ISO>"
const WELFARE_MEM_HEADER  = 'Welfare Memory';
let _SETTINGS = null;              // per execution: the Settings tab, read once (_settings_)
// __43_ (F86-2): sends queued while the script lock is held, run after it is released (doPost only).
let _DEFER = null;               // { sends: [{label, fn}], keys: [idempotency keys to register after the sends] }
let _AUDIT_CTX = '';             // __43_ (F86-7): 'tpl=... wb=...' appended to every audit row of a doPost run
const CHECKER_LOCK_WAIT_MS   = 20000;          // checker waits this long for the script lock (doPost holds it briefly)
const SHORT_LOCK_WAIT_MS     = 10000;          // re-take the lock after sends: mark col AA sent, register keys
const LADDER_RESEND_AFTER_MS = 3 * 60 * 1000;  // a claimed step still unsent after this is re-sent once
const ALLCLEAR_WAIT_MS       = 20000;          // All Clear waits at most this long for in-flight ladder alerts

const sp = PropertiesService.getScriptProperties();
const tid = sp.getProperty('REPORT_TEMPLATE_ID');
if(tid) CONFIG.REPORT_TEMPLATE_ID = tid;

// Derive the correct emergency services number from the configured country code.
// Used in all alert email templates so contacts see the right number for their region.
const EMERGENCY_NUMBER = (function() {
    const map = { '+64': '111', '+61': '000', '+44': '999', '+1': '911' };
    return map[CONFIG.COUNTRY_CODE] || '111';
})();

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('🛡️ OTG Admin')
      .addItem('1. Setup Client Reporting', 'setupClientReporting')
      .addItem('2. Run Monthly Stats', 'runMonthlyStats')
      .addItem('3. Run Travel Report', 'generateWorkerTravelReport')
      .addSeparator()
      .addItem('Send Health Email Now', 'sendHealthEmail')
      .addItem('Run System Diagnostics', 'runDiagnostics')
      .addItem('Geocode Site Locations', 'geocodeSiteLocations')
      .addItem('Force Sync Forms', 'getGlobalForms')
      .addSeparator()
      .addItem("Release a worker's phone", 'releaseWorkerPhone')        // __61_ (S117-D3)
      .addItem("Set up a worker's phone with a code", 'issueSetupCode')  // __66_ (S158B section B)
      .addItem('Set a contact for workers', 'setContactForWorkers')         // __66_ (section C)
      .addItem('Send a test to a contact', 'sendContactTest')               // __66_ (section C)
      .addItem('Stop setting a contact by admin', 'stopAdminContact')       // __66_ (section C)
      .addItem('Set up or repair workbook', 'initWorkbook')            // __61_ (initWorkbook, P2-3)
      .addToUi();
}

// ==========================================
// 3. WEB HANDLERS (GET/POST)
// ==========================================
function doGet(e) {
  try {
      _settingsReset_();   // __48_: Settings are read once per execution
      if(!e || !e.parameter) return sendResponse(e, {status:"error", message:"No Params"});
      const p = e.parameter;
   // NEW: Version Ping for System Info
      if (p.action === 'ping') {
          return sendResponse(e, { status: "success", version: CONFIG.VERSION, build: TEMPLATE_BUILD });
      }
      const _keyOk = (p.key === CONFIG.MASTER_KEY || p.key === CONFIG.WORKER_KEY);   // __60_ (S3-7)
      if ((p.action === 'getDistance' || p.action === 'getDistanceWithTrail' || p.action === 'getGlobalForms') && !_keyOk)
          return sendResponse(e, {status:"error"});   // __60_ (S3-7): these use the organisation's ORS allowance / read the forms
      if (p.action === 'getDistance' && p.start && p.end) {
          const dist = getRouteDistance(p.start, p.end);
          return sendResponse(e, { status: "success", km: dist });
      }
      if (p.action === 'getDistanceWithTrail' && p.trail) {
          const _rt = _routeTrail_(p.trail);   // __62_ (F127-1 fix 3): strict request, one retry with the old body
          return _rt !== null
              ? sendResponse(e, { status: 'success', km: _rt.km, type: 'road-trail', ors: _rt.mode })
              : sendResponse(e, { status: 'error', message: 'ORS waypoint routing failed' });
      }
      if(p.test) return (p.key === CONFIG.MASTER_KEY) ? sendResponse(e, {status:"success"}) : sendResponse(e, {status:"error"});
      if(p.key === CONFIG.MASTER_KEY && !p.action) return sendResponse(e, _dashboardExtras_(getDashboardData()));   // __55_ (R75): + groups, notices
      if(p.action === 'sync') return (p.key === CONFIG.MASTER_KEY || p.key === CONFIG.WORKER_KEY) ? sendResponse(e, getSyncData(p.worker, p.deviceId, p.key === CONFIG.MASTER_KEY, p.alarmId, p.alarmCheck)) : sendResponse(e, {status:"error"});   // __59_ (S3-3); __63_ (BE4) alarmId; __64_ (BE6) alarmCheck
      if(p.action === 'noticeCheck') return (p.key === CONFIG.MASTER_KEY || p.key === CONFIG.WORKER_KEY) ? sendResponse(e, handleNoticeCheck_(p.worker, p.deviceId, p.key === CONFIG.MASTER_KEY)) : sendResponse(e, {status:"error"});   // __59_ (S3-3)   // __57_: ids only, read only
      if(p.action === 'getGlobalForms') return sendResponse(e, getGlobalForms());
      if(p.action === 'viewProcedures' && p.siteName) {
          if (p.key !== CONFIG.MASTER_KEY && p.key !== CONFIG.WORKER_KEY) return sendResponse(e, {status:'error'});
          return getEmergencyProceduresViewer(p.siteName, p.companyName || '');
      }
      return sendResponse(e, {status:"error"});
  } catch(err) { _errAudit_('doGet:error', err); return sendResponse(e, {status:"error", message: "Server error"}); }   // __60_ (S3-8)
}

/**
 * PATCHED: Master Entry Point
 * Integrated routing for Site Procedures and Notice Acknowledgments.
 */
function doPost(e) {
  if(!e || !e.parameter) return sendJSON({status:"error"});
  if(e.parameter.key !== CONFIG.MASTER_KEY && e.parameter.key !== CONFIG.WORKER_KEY) return sendJSON({status:"error"});
  const _ep = e.parameter;
  _cleanInputs_(_ep);   // __58_ (S3-1): GPS and worker name checked before anything uses them (busy path too)
  _fixTimeClean_(_ep);  // __62_ (F126-4): GPS Timestamp = the phone's real fix time if believable, else '' (busy path too)
  _settingsReset_();   // __48_: Settings are read once per execution
  _AUDIT_CTX = _auditCtxFor_(_ep); // __43_ (F86-7): template name + worker build on every audit row of this run
  const _epStatusIn = String(_ep['Alarm Status'] || ''); // __44_: as sent - handleWorkerPost may rewrite it (PIN clear)

  const lock = LockService.getScriptLock();
  const _lockT0 = Date.now();
  if (lock.tryLock(10000)) {
      _AUDIT_LOCKWAIT_MS = Date.now() - _lockT0; // __38_: recorded on every audit row from this run
      // __43_ (F86-2): everything that sends (alerts, All Clear, form email, test alert) is queued while the lock is
      // held and sent after it is released, so another post or the checker never waits for an email to go out.
      _DEFER = { sends: [], keys: [] };
      const _ikey = String(_ep.idempotencyKey || '');
      let reply, threw = false, lockHeldMs = 0, setInflight = false;
      const _h0 = Date.now();
      try {
          if (_ikey && _inflightGet_(_ikey)) {
              // The same event is still being sent by another run (it holds no lock while it sends). Busy makes the
              // phone retry; by then the key is registered and the retry is acked as a duplicate.
              _audit_('doPost:inflight', _ep['Worker Name'], '', '', '', _ep['Alarm Status'], _ikey,
                      'this event is still being sent by another run - replied Busy');
              reply = { status: 'error', message: 'Busy' };
          } else {
              reply = _doPostRoute_(_ep);
          }
      } catch(err) {
          threw = true;
          _audit_('doPost:error', _ep['Worker Name'], '', '', '', _ep['Alarm Status'], _ep.idempotencyKey,
                  err.toString().substring(0, 200));
          reply = {status:"error", message: "Server error - please retry"};   // __60_ (S3-8): the detail is in the Audit row above
      }
      finally {
          if (_ikey && _DEFER && (_DEFER.sends.length || _DEFER.keys.length)) { _inflightSet_(_ikey, true); setInflight = true; }
          // __38_: commit pending sheet writes before the next execution can take the lock.
          try { SpreadsheetApp.flush(); } catch (_) {}
          lockHeldMs = Date.now() - _h0;
          lock.releaseLock();
      }

      // ---- lock released: send ----
      // A throw still sends what was queued before it (an alarm alert queued ahead of a later error must go out),
      // then replies error so the phone retries. A duplicate beats a miss.
      const job = _DEFER; _DEFER = null;
      const res = _runDeferred_(job.sends);
      if (!threw && res.failed === 0 && job.keys.length) {
          // A1: the key is registered only once the sends are done. Under a short lock: IDEM_KEYS_V1 is read-modify-write.
          _withShortLock_('idem-register', function (got) { job.keys.forEach(function (k) { _idemRegisterNow_(k); }); });
      }
      if (setInflight) _inflightSet_(_ikey, false);
      if (job.sends.length || lockHeldMs >= 2000 || _isAlarmFamilyPost_({ action: _ep.action, 'Alarm Status': _epStatusIn })) {   // __44_ (F88-5a): every alarm-family post
          _audit_('doPost:sends', _ep['Worker Name'], '', '', '', _epStatusIn, _ikey,
                  'lockHeld=' + lockHeldMs + 'ms sends=' + job.sends.length + ' ok=' + res.ok + ' failed=' + res.failed +
                  ' sendTime=' + res.ms + 'ms (after lock release)');
      }
      if (!threw && res.failed > 0) reply = { status: 'error', message: 'Alert send failed - please retry' };
      return sendJSON(reply);
  } else {
      // A1 OPTION 2 (session 72): the lock could not be obtained within 10 s.
      // For life-safety alarms, alert the contacts NOW without touching the sheet,
      // then still reply "Busy" so the worker's outbox keeps retrying and the row
      // lands once the lock frees. _busyPathAlert_() never throws.
      _busyPathAlert_(e.parameter);
      _audit_('doPost:BUSY', e.parameter['Worker Name'], '', '', '', e.parameter['Alarm Status'],
              e.parameter.idempotencyKey, 'Script lock not obtained within 10 s - replied Busy (alarm posts alert via busy path)');
      return sendJSON({status:"error", message:"Busy"});
  }
}

/** __43_: doPost routing, run while the script lock is held. Returns the reply object. */
function _doPostRoute_(p) {
    _rfInvalidate_(); _GATE_CTX = null;   // __59_: per post
    const _gate = _alarmGate_(p);   // __58_ (S3-2): Resolve needs the master key; during an alarm only the registered phone may lower it
    if (_gate) return _gate;
    if (p.action === 'resolve') { handleResolvePost(p); return { status: 'success' }; }
    if (p.action === 'registerDevice') return handleRegisterDevice(p);
    if (p.action === 'contactsUpdate') return handleContactsUpdate(p);   // __61_ (S113-3)
    if (p.action === 'claimSetup') return handleClaimSetup(p);           // __66_ (S158B section B): set up a phone with a code
    if (p.action === 'acknowledgeNotice') return handleNoticeAck(p);   // NEW 3: Notice Acknowledgments
    if (p.action === 'uploadEmergencyProcedures') {
        // __51_ (R63): a duplicate delivery must not save the photos or archive the old links a second time. The reply stays
        // 'success' (the form is saved by handleWorkerPost and the phone must not retry); a refusal is an Audit row (procedures:*).
        let _proc = { status: 'skipped' };
        if (!(p.idempotencyKey && _idemSeen_(p.idempotencyKey))) {
            try { _proc = updateSiteEmergencyProcedures(p); }
            catch (perr) { _proc = { status: 'error', message: String(perr).substring(0, 160) }; _audit_('procedures:error', p['Worker Name'], '', '', '', 'PROCEDURES_UPDATED', p.idempotencyKey, String(perr).substring(0, 160)); }
        }
        handleWorkerPost(p);
        return _proc.status === 'error' ? { status: 'success', procedures: 'not saved: ' + _proc.message } : { status: 'success' };
    }
    if (p.action === 'notifySafety') return handleSafetyResolution(p);
    if (p.action === 'broadcast') return handleBroadcast(p);
    if (p.action === 'workerTopic') return handleWorkerTopic(p);           // __48_ (R04): "Set up phone alerts"
    if (p.action === 'workerTopicTest') return handleWorkerTopicTest(p);   // __48_ (R04): one test a minute
    handleWorkerPost(p);
    return { status: 'success' };
}

/**
 * __43_ (F86-2): run fn now, or - inside a locked doPost section - queue it to run after the lock is released.
 * Everything that contacts the outside world (MailApp, SMS, ntfy, geocoding) goes through here on the doPost path.
 */
function _sendOrQueue_(label, fn) {
    if (_DEFER) { _DEFER.sends.push({ label: label, fn: fn }); return; }
    fn();
}

/** __43_: run queued sends in order. One that throws never stops the rest. Returns { ok, failed, ms }. */
function _runDeferred_(sends) {
    const res = { ok: 0, failed: 0, ms: 0 };
    (sends || []).forEach(function (s) {
        const t0 = Date.now();
        try { s.fn(); res.ok++; }
        catch (err) {
            res.failed++;
            _audit_('doPost:send-FAILED', '', '', '', '', '', '', s.label + ' threw after ' + (Date.now() - t0) + 'ms: ' +
                    String(err).substring(0, 200));
        }
        res.ms += Date.now() - t0;
    });
    return res;
}

/**
 * __43_: take the script lock briefly after the sends (mark col AA sent, register idempotency keys), then release.
 * fn(got) runs either way; got = false means the lock was not obtained and fn decides what is safe to do.
 */
function _withShortLock_(label, fn) {
    const lock = LockService.getScriptLock();
    let got = false;
    try { got = lock.tryLock(SHORT_LOCK_WAIT_MS); } catch (_) { got = false; }
    try { fn(got); }
    catch (err) { _audit_(label + ':error', '', '', '', '', '', '', String(err).substring(0, 200)); }
    finally {
        if (got) { try { SpreadsheetApp.flush(); } catch (_) {} lock.releaseLock(); }
    }
    if (!got) _audit_(label + ':no-lock', '', '', '', '', '', '', 'script lock not obtained within ' + SHORT_LOCK_WAIT_MS + ' ms');
}

/** __43_: an event whose sends are still running in another execution. CacheService; never throws. */
function _inflightGet_(key) {
    try { return CacheService.getScriptCache().get('INFLIGHT_' + String(key).substring(0, 200)) === '1'; } catch (_) { return false; }
}
function _inflightSet_(key, on) {
    try { CacheService.getScriptCache().put('INFLIGHT_' + String(key).substring(0, 200), on ? '1' : '0', on ? 300 : 1); } catch (_) {}
}

/** __43_ (F86-7): 'tpl=<Template Name> wb=<Worker Build>' for the audit rows of one post ('' when neither is sent). */
function _auditCtxFor_(p) {
    const bits = [];
    const t = String((p && p['Template Name']) || '').trim();
    const wb = String((p && p['Worker Build']) || '').trim();
    if (t) bits.push('tpl=' + t.substring(0, 60));
    if (wb) bits.push('wb=' + wb.substring(0, 30));
    return bits.join(' ');
}

/**
 * A1 OPTION 2 - alert contacts when doPost cannot get the script lock.
 * Applies to PANIC, DURESS and Critical Timing OVERDUE ALARM posts only.
 *
 * Runs WITHOUT the script lock, so it must never write to the sheet or to
 * IDEM_KEYS_V1. Reads only.
 *
 * Dedup: the worker outbox retries a Busy reply every few seconds. Without a
 * guard, every busy retry would re-alert the contacts. A CacheService entry
 * keyed on the idempotency key allows ONE busy-path alert per event. The normal
 * path (handleWorkerPost) still alerts when the row finally saves, so the worst
 * case is two alert rounds per event - accepted by Russell (session 72).
 */
function _busyPathAlert_(p) {
    try {
        if (!p) return;
        const act = (p.action || '').toString();
        const NON_ALERT_ACTIONS = ['resolve', 'registerDevice', 'acknowledgeNotice',
                                   'uploadEmergencyProcedures', 'notifySafety', 'broadcast', 'contactsUpdate', 'claimSetup'];   // __61_; __66_ claimSetup
        if (NON_ALERT_ACTIONS.indexOf(act) > -1) return;

        const status = (p['Alarm Status'] || '').toString().toUpperCase();
        if (status.includes('ALARM_GPS_PULSE')) return;
        const isCriticalOverdue = status.includes('OVERDUE ALARM') && p['Critical Timing'] === 'true';
        const isAlarm = status.includes('PANIC') || status.includes('DURESS') || isCriticalOverdue;
        if (!isAlarm) return;

        // One busy-path alert per event (idempotency key). Put the marker BEFORE
        // sending so a near-simultaneous retry is very unlikely to double up.
        const key = (p.idempotencyKey || '').toString();
        if (key) {
            const cache = CacheService.getScriptCache();
            const cacheKey = 'BUSYALERT_' + key.substring(0, 200);
            if (cache.get(cacheKey)) {
                console.log('[busyPath] Already alerted for ' + key + ' - skipping.');
                return;
            }
            cache.put(cacheKey, '1', 21600); // 6 h, the CacheService maximum
        }

        // Read-only lookup of the worker's open row notes, so triggerAlerts() can
        // detect Critical Timing and travel wording exactly as the normal path does.
        const alertPayload = Object.assign({}, p);
        delete alertPayload['Row Under Duress'];   // __73_ (backend S214R-F1): set below from col K only
        let visitNotes = '';
        try {
            const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
            _rfInvalidate_();   // __59_: no lock is held here - always read afresh
            const _lrB = sheet ? _latestRowFor_(sheet, p['Worker Name'], _readWidth_(sheet)) : null;   // __59_ (P2-8): shared finder
            if (_lrB) {
                // __42_ (B1): read through col AA so the ladder-started check sees the ladder memory.
                const data = [_lrB.data];
                for (let i = data.length - 1; i >= 0; i--) {
                    if (data[i]) {
                        const st = String(data[i][10]);
                        const closed = st.includes('DEPARTED') || st.includes('COMPLETED') ||
                                       st.includes('DATA_ENTRY_ONLY') || st.includes('USER_SAFE') ||
                                       st.includes('PRE_VISIT');
                        if (!closed) {
                            visitNotes = String(data[i][11] || '');
                            // Critical Timing merge: once due, word it as ladder step 1 (urgent).
                            const due = new Date(data[i][20]);
                            if (isCriticalOverdue && _ladderStartedFor_(st, data[i][LADDER_MEM_COL - 1], data[i][20])) {
                                console.log('[busyPath] Server ladder already alerting - skipping.');
                                return;
                            }
                            if (isCriticalOverdue && !isNaN(due.getTime()) && new Date() >= due) {
                                alertPayload['Alarm Status'] = 'EMERGENCY - CRITICAL TIMING BREACH';
                            }
                            if (_alarmRank_(st) === 5) alertPayload['Row Under Duress'] = 'true';   // __72_ (S211-D2)
                        }
                        break;
                    }
                }
            }
        } catch (readErr) { console.warn('[busyPath] Visit notes lookup failed: ' + readErr); }
        if (isCriticalOverdue && !visitNotes.includes('[CRITICAL_TIMING]')) {
            visitNotes = (visitNotes + ' [CRITICAL_TIMING]').trim();
        }
        alertPayload['Visit Notes'] = alertPayload['Visit Notes'] || visitNotes;

        console.warn('[busyPath] Lock busy - alerting contacts directly for ' +
                     (p['Worker Name'] || '?') + ' status=' + status + ' key=' + key);
        triggerAlerts(alertPayload, 'IMMEDIATE');
    } catch (err) {
        console.error('[busyPath] Alert failed: ' + err.toString());
    }
}

// ==========================================
// 4. REPORTING ENGINE (BI LAYER)
// ==========================================

function setupClientReporting() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt("Setup Client Reporting", "Enter exact Client Company Name (as it appears in 'Sites' tab):", ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  
  const clientName = resp.getResponseText().trim();
  if (!clientName) return;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let indexSheet = ss.getSheetByName('Reporting');
  if (!indexSheet) {
      indexSheet = ss.insertSheet('Reporting');
      indexSheet.appendRow(["Client Name", "Report Sheet ID", "Last Updated"]);
      indexSheet.getRange(1,1,1,3).setFontWeight("bold").setBackground("#e2e8f0");
  }

  const newSheetName = `Stats - ${clientName}`;
  let reportSheet = ss.getSheetByName(newSheetName);
  if (reportSheet) { ui.alert("Sheet already exists!"); return; }
  
  reportSheet = ss.insertSheet(newSheetName);
  reportSheet.appendRow(["Month", "Total Visits", "Total Hours", "Avg Duration", "Safety Checks %", "Numeric Sums (Mileage/etc)"]);
  reportSheet.setFrozenRows(1);
  reportSheet.getRange(1,1,1,6).setFontWeight("bold").setBackground("#1e40af").setFontColor("white");

  indexSheet.appendRow([clientName, reportSheet.getSheetId().toString(), new Date()]);
  ui.alert(`✅ Reporting setup for ${clientName}. \n\nYou can now run 'Monthly Stats' to populate this sheet.`);
}

function runMonthlyStats() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt("Run Monthly Stats", "Enter Month (YYYY-MM):", ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  
  const monthStr = resp.getResponseText().trim();
  if (!/^\d{4}-\d{2}$/.test(monthStr)) { ui.alert("Invalid format. Use YYYY-MM."); return; }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const visitsSheet = ss.getSheetByName('Visits');
  const indexSheet = ss.getSheetByName('Reporting');
  
  if (!visitsSheet || !indexSheet) { ui.alert("Missing 'Visits' or 'Reporting' tabs."); return; }

  const data = visitsSheet.getDataRange().getValues();
  const headers = data.shift();
  
  const dateIdx = headers.indexOf("Timestamp");
  const compIdx = headers.indexOf("Location Name"); 
  const reportIdx = headers.indexOf("Visit Report Data");
  
  const start = new Date(monthStr + "-01");
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);

  const stats = {}; 

  data.forEach(row => {
      const d = new Date(row[dateIdx]);
      if (d >= start && d <= end) {
          let client = "Unknown";
          const clientList = indexSheet.getDataRange().getValues().map(r => r[0]);
          const locName = row[compIdx].toString();
          
          const matchedClient = clientList.find(c => locName.includes(c));
          if (matchedClient) client = matchedClient;
          else return; 

          if (!stats[client]) stats[client] = { visits: 0, duration: 0, sums: {} };
          stats[client].visits++;
          
          const jsonStr = row[reportIdx];
          if (jsonStr && jsonStr.startsWith("{")) {
              try {
                  const report = JSON.parse(jsonStr);
                  for (const [k, v] of Object.entries(report)) {
                      const num = parseFloat(v);
                      if (!isNaN(num)) {
                          if (!stats[client].sums[k]) stats[client].sums[k] = 0;
                          stats[client].sums[k] += num;
                      }
                  }
              } catch(e) {}
          }
      }
  });

  const clients = indexSheet.getDataRange().getValues();
  let updatedCount = 0;

  clients.forEach(row => {
      const clientName = row[0];
      const sheetId = row[1];
      if (stats[clientName]) {
          const allSheets = ss.getSheets();
          const targetSheet = allSheets.find(s => s.getSheetId().toString() === sheetId.toString());
          
          if (targetSheet) {
              const s = stats[clientName];
              const sumStr = Object.entries(s.sums).map(([k,v]) => `${k}: ${v}`).join(", ");
              
              targetSheet.appendRow([
                  monthStr,
                  s.visits,
                  (s.visits * 0.5).toFixed(1), 
                  "N/A",
                  "100%",
                  sumStr
              ]);
              updatedCount++;
          }
      }
  });

  ui.alert(`Stats Run Complete. Updated ${updatedCount} client sheets.`);
}

function generateWorkerTravelReport() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const visitsSheet = ss.getSheetByName('Visits');
  if (!visitsSheet) { SpreadsheetApp.getUi().alert("Error: 'Visits' sheet not found."); return; }

  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt("Run Travel Report", "Enter Month (YYYY-MM):", ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;

  const monthStr = resp.getResponseText().trim();
  if (!/^\d{4}-\d{2}$/.test(monthStr)) { ui.alert("Invalid format. Use YYYY-MM."); return; }

  const reportSheetName = "Travel Report - " + monthStr;
  let reportSheet = ss.getSheetByName(reportSheetName);
  if (reportSheet) ss.deleteSheet(reportSheet);
  reportSheet = ss.insertSheet(reportSheetName);

  const data = visitsSheet.getDataRange().getValues();
  const headers = data.shift();

  const col = {
    worker:   headers.indexOf("Worker Name"),
    arrival:  headers.indexOf("Timestamp"),
    report:   headers.indexOf("Visit Report Data"),
    location: headers.indexOf("Location Name")
  };

  const tz    = Session.getScriptTimeZone();
  const start = new Date(monthStr + "-01T00:00:00");
  const end   = new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59);

  // ── Build site name → company lookup from Sites sheet ────────────────────────
  const siteCompanyMap = {};
  const sitesSheet = ss.getSheetByName('Sites');
  if (sitesSheet && sitesSheet.getLastRow() > 1) {
    const sData = sitesSheet.getRange(2, 1, sitesSheet.getLastRow() - 1, 4).getValues();
    sData.forEach(function(r) {
      // Sites sheet: A=Assigned To, B=Template Name, C=Company Name, D=Site Name
      const siteName    = String(r[3] || '').trim();
      const companyName = String(r[2] || '').trim();
      if (siteName) siteCompanyMap[siteName] = companyName;
    });
  }

  // Keys that are promoted to named columns — excluded from extra-fields discovery.
  // Distance keys are matched by regex below so not listed here.
  const SKIP_KEYS = new Set(['trip start point', 'trip destination', 'company name', 'company']);

  // ── Pass 1: filter to Travel Report rows, discover extra field keys ──────────
  const trips      = [];
  const extraKeyOrder = []; // insertion-ordered unique extra keys
  const extraKeySet   = new Set();

  data.forEach(function(row) {
    const d = new Date(row[col.arrival]);
    if (d < start || d > end) return;
    const worker = String(row[col.worker] || '').trim();
    if (!worker) return;

    const raw = row[col.report];
    if (!raw || typeof raw !== 'string' || raw.charAt(0) !== '{') return;

    var json;
    try {
      var _raw = JSON.parse(raw);
      json = {};
      for (var _k in _raw) { json[_k.toLowerCase()] = _raw[_k]; }
    } catch(e) { return; }

    // Travel Report filter: presence of trip endpoint keys (only injected by _injectTripEndpointFields)
    if (!json.hasOwnProperty('trip start point') && !json.hasOwnProperty('trip destination')) return;

    // Extract standard fields
    // Site name comes from the Visits sheet Location Name column (most reliable source).
    var site    = col.location > -1 ? String(row[col.location] || '').trim() : '';
    // Company: look up from Sites sheet using site name; fall back to JSON fields if present.
    var company = (site && siteCompanyMap[site]) ? siteCompanyMap[site]
                : String(json['company name'] || json['company'] || '').trim();
    var from    = String(json['trip start point'] || '').trim();
    var to      = String(json['trip destination']  || '').trim();

    // Distance: first key matching /km|odo|dist/i (excluding endpoint keys)
    var dist = '';
    for (var k in json) {
      if (SKIP_KEYS.has(k)) continue;
      if (k.charAt(0) === '_') continue;   // __51_ (R55): diagnostics such as _distBreadcrumbs are not the distance
      if (/km|odo|dist/i.test(k)) {
        var v = parseFloat(json[k]);
        if (!isNaN(v)) { dist = v; break; }
      }
    }

    // __51_ (R55): how the worker app worked the distance out (Visit Report Data _distMethod; the keys were lower-cased above)
    var method = json.hasOwnProperty('_distmethod') ? json['_distmethod'] : '';
    var calcKm = json.hasOwnProperty('_distcalckm') ? json['_distcalckm'] : '';   // __51_ (R55 phase 2, worker __24_)

    // Collect remaining keys as extra columns (stable insertion order)
    for (var ek in json) {
      if (SKIP_KEYS.has(ek)) continue;
      if (ek.charAt(0) === '_') continue;   // __51_ (R55): diagnostics are never extra columns
      if (/km|odo|dist/i.test(ek)) continue;
      if (!extraKeySet.has(ek)) {
        extraKeySet.add(ek);
        extraKeyOrder.push(ek);
      }
    }

    trips.push({ date: d, worker: worker, site: site, company: company, from: from, to: to, dist: dist, method: method, calcKm: calcKm, json: json });
  });

  if (trips.length === 0) {
    ui.alert("No Travel Report submissions found for " + monthStr + ".");
    ss.deleteSheet(reportSheet);
    return;
  }

  // Sort chronologically, then alphabetically by worker within the same timestamp
  trips.sort(function(a, b) { return a.date - b.date || a.worker.localeCompare(b.worker); });

  // Sort extra keys alphabetically for consistent column order
  const extraKeys = extraKeyOrder.slice().sort();

  // Title-case helper for column headers
  function toTitleCase(str) {
    return str.replace(/\b\w/g, function(c) { return c.toUpperCase(); });
  }

  // ── Build header row ─────────────────────────────────────────────────────────
  const FIXED_HEADERS = ["Worker Name", "Date", "Site Name", "Company", "From", "To", "Total km", "Distance method"];   // __51_ (R55)
  const allHeaders    = FIXED_HEADERS.concat(extraKeys.map(toTitleCase)).concat(['Check route']);   // __69_ (S132-1): last column
  const numCols       = allHeaders.length;

  // Title
  reportSheet.getRange(1, 1).setValue("Travel Report: " + monthStr)
    .setFontWeight("bold").setFontSize(14);

  // Header row
  const headerRange = reportSheet.getRange(2, 1, 1, numCols);
  headerRange.setValues([allHeaders])
    .setFontWeight("bold")
    .setBackground("#e2e8f0")
    .setBorder(false, false, true, false, false, false);

  // ── Data rows ────────────────────────────────────────────────────────────────
  const rows = trips.map(function(t) {
    var dateStr = _ampm_(Utilities.formatDate(t.date, tz, "dd/MM/yyyy h:mm a"));   // __47_ (R46)
    var fixed   = [t.worker, dateStr, t.site, t.company, t.from, t.to, t.dist !== '' ? t.dist : '-', _distMethodLabel_(t.method) + _distEditedNote_(t.calcKm, t.dist)];
    var extra   = extraKeys.map(function(k) {
      var val = t.json[k];
      if (val === undefined || val === null || val === '') return '';
      if (typeof val === 'boolean') return val ? 'Yes' : 'No';
      return String(val);
    });
    const _rl = _travelRouteLink_(t.json['_disttrail']);   // __69_ (S132-1): keys were lower-cased in pass 1
    return fixed.concat(extra).concat([_rl ? '=HYPERLINK("' + _rl + '","Check route")' : '']);
  });

  reportSheet.getRange(3, 1, rows.length, numCols).setValues(rows);

  // ── Totals row ───────────────────────────────────────────────────────────────
  var totalKm = trips.reduce(function(sum, t) {
    return sum + (typeof t.dist === 'number' ? t.dist : 0);
  }, 0);
  var totalsRow = new Array(numCols).fill('');
  totalsRow[0] = 'TOTAL (' + trips.length + ' trip' + (trips.length !== 1 ? 's' : '') + ')';
  totalsRow[6] = totalKm > 0 ? totalKm.toFixed(1) : '-';

  var totalsRange = reportSheet.getRange(3 + rows.length, 1, 1, numCols);
  totalsRange.setValues([totalsRow])
    .setFontWeight("bold")
    .setBorder(true, false, false, false, false, false);

  reportSheet.autoResizeColumns(1, numCols);
  // __51_ (R55): the figures may be used for travel claims, so say how to read the method column.
  var methodNote = reportSheet.getRange(5 + rows.length, 1);
  methodNote.setValue('Distance method: how the worker app worked the km figure out. The worker can overwrite the figure after the app has calculated it; from worker build __24_ the column says when the reported km differs from the calculated one.');
  methodNote.setFontStyle('italic');
  // __69_ (S132-1): what the link is, and its limit
  reportSheet.getRange(6 + rows.length, 1).setValue('Check route: opens Google Maps with the trip\'s first and last GPS points and up to 8 points between them. ' +
    'Google draws its own route through those points, so it is a guide for checking a figure, not proof of the road driven.').setFontStyle('italic');
  ui.alert("Travel Report generated — " + trips.length + " trip(s) for " + monthStr + ".");
}

// ==========================================
// 5. CORE LOGIC (WORKER/MONITOR)
// ==========================================

/**
 * RE-ENGINEERED: handleResolvePost
 * Logic: Updates the Visit record AND triggers "All Clear" alerts to contacts.
 */
function handleResolvePost(p) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Visits');
    const workerName = p['Worker Name'];
    const lastRow = sheet.getLastRow();
    let rowUpdated = false;
    let _hqAudience = 'none';   // __45_ (F89-2)
    // __53_: what the supervisor said. LEFT / ONSITE from Monitor __14_+; '' from an older Monitor = the old behaviour (close).
    const _outcome = String(p['Resolve Outcome'] || '').trim().toUpperCase();
    let _mins = parseInt(p['Extend Minutes'], 10);
    if (!(_mins >= 5 && _mins <= 240)) _mins = 10;
    let _stillMonitored = false;
    let _latest = null;          // __53_: the worker's latest row in sheet order (PRE_VISIT / DATA_ENTRY_ONLY records skipped)

    if (lastRow > 1) {
        // __59_ (P2-8, P2-9): the shared row finder, and the LATEST row only. Before, Resolve walked back past a normal latest
        // visit to an older alarm row, closed it and sent an All Clear for it.
        const _lrR = _latestRowFor_(sheet, workerName, _readWidth_(sheet));
        _rfInvalidate_();
        const startRow = _lrR ? _lrR.row : 2;
        // A14 (session 72): read through col L - Notes. Reading only A-K made rowData[11]
        // undefined, so the line below wrote the word "undefined" over the visit Notes
        // and erased the [CRITICAL_TIMING] / [START_GPS] tags.
        // __45_ (F89-2): read through col AA so the All Clear audience can be decided from what was sent.
        const data = _lrR ? [_lrR.data] : [];   // __59_ (P2-9): only the latest row
        for (let i = data.length - 1; i >= 0; i--) {
            const rowData = data[i];
            if (rowData) {
                const status = String(rowData[10]);
                const _su = status.toUpperCase();
                const _isRecord = _su.includes('PRE_VISIT') || _su.includes('DATA_ENTRY_ONLY');
                const _isLatest = !_latest && !_isRecord;
                if (_isLatest) _latest = { row: startRow + i, data: rowData };
                // Targets active safety alerts (__53_: SOS and WELFARE_MISSED added)
                if (status.includes('EMERGENCY') || status.includes('PANIC') || status.includes('DURESS') || status.includes('OVERDUE') ||
                    status.includes('SOS') || status.includes('WELFARE_MISSED')) {
                    const targetRow = startRow + i;
                    _hqAudience = _alertAudience_(rowData);   // __45_ (F89-2): before the row is overwritten
                    const _due = new Date(rowData[20]);
                    const _hasDue = !!rowData[20] && !isNaN(_due.getTime());
                    if (_outcome === 'ONSITE' && _isLatest && _hasDue) {
                        // __53_: the worker is still on site - restore the visit, keep it open, push the due time out.
                        const _now = new Date();
                        const _restored = String(rowData[11] || '').includes('Travel to') ? 'TRAVELLING' : 'ARRIVED';
                        const _newDueMs = Math.max(_due.getTime(), _now.getTime() + _mins * 60000);
                        sheet.getRange(targetRow, 11).setValue(_restored);
                        if (_newDueMs > _due.getTime()) sheet.getRange(targetRow, 21).setValue(new Date(_newDueMs).toISOString());
                        const _tag = '[HQ RESOLVED ' + _fmtLocal_(_now, 'h:mm:ss a') + ' - still on site, due out ' + _fmtLocal_(new Date(_newDueMs), 'h:mm a') + ']';
                        sheet.getRange(targetRow, 12).setValue(_cell_((String(rowData[11] || '') + "\n" + _tag + ' ' + (p['Notes'] || '')).trim()));
                        _welfareAfterPinClear_(sheet, targetRow, rowData, _now, workerName);
                        _audit_('handleResolvePost:onsite', workerName, targetRow, status, _restored, p['Alarm Status'], p.idempotencyKey,
                                'still on site - row stays open, due ' + (_newDueMs > _due.getTime() ? 'moved to ' : 'kept at ') + new Date(_newDueMs).toISOString() +
                                ' (asked +' + _mins + ' min); a fresh ladder runs from it');
                        _stillMonitored = true;
                    } else {
                        sheet.getRange(targetRow, 11).setValue(_cell_(p['Alarm Status'])); 
                        _audit_('handleResolvePost', workerName, targetRow, status, p['Alarm Status'], p['Alarm Status'], p.idempotencyKey, 'alarm resolved');
                        if (_outcome === 'ONSITE') {
                            _audit_('handleResolvePost:onsite-closed', workerName, targetRow, status, p['Alarm Status'], p['Alarm Status'], p.idempotencyKey,
                                    'supervisor said still on site, but ' + (!_isLatest ? 'this is not the worker\'s latest row' : 'the row has no readable due time') +
                                    ' - closed as before; nothing is watching this worker');
                        }
                        sheet.getRange(targetRow, 12).setValue(_cell_((String(rowData[11] || '') + "\n" + (p['Notes'] || '')).trim())); 
                    }
                    rowUpdated = true;
                    break;
                }
            }
        }

        // NOTE: The second loop that used to close stale ARRIVED rows has been removed.
        // triggerEscalation() now updates the existing row in place (see one-row-per-visit
        // architecture), so there is no orphaned ARRIVED row to sweep up here.
    }
    
    // Fallback: If no active visit is found, log the resolution as a new entry
    if (!rowUpdated) {
        // __53_ (F103-1): never append over an OPEN visit. The new row would become the worker's latest, and the checker
        // (and the Monitor) only look at the latest row - the open visit would no longer be escalated.
        if (_latest) {
            const _ls = String(_latest.data[10] || '').toUpperCase();
            const _lDue = new Date(_latest.data[20]);
            const _lOpen = !['DEPARTED', 'COMPLETED', 'DATA_ENTRY_ONLY', 'USER_SAFE', 'PRE_VISIT'].some(w => _ls.includes(w)) &&
                           !!_latest.data[20] && !isNaN(_lDue.getTime());
            if (_lOpen) {
                _audit_('handleResolvePost:open-visit-kept', workerName, _latest.row, _latest.data[10], '', p['Alarm Status'], p.idempotencyKey,
                        'no alarm row to resolve and the latest row is an open visit - nothing appended (it would have hidden the visit ' +
                        'from the overdue checks), no All Clear');
                return;
            }
        }
        const ts = new Date();
        const dateStr = _localCell_(ts);   // __47_ (R47): col B "22 Oct 2026, 3:16 pm" (text)
        const row = [
            ts.toISOString(), dateStr, workerName, _txt_(p['Worker Phone Number']),   // __46_ (R38): phones as text
            p['Emergency Contact Name'], _txt_(p['Emergency Contact Number']), p['Emergency Contact Email'],
            p['Escalation Contact Name'], _txt_(p['Escalation Contact Number']), p['Escalation Contact Email'], 
            p['Alarm Status'], p['Notes'], p['Location Name'], p['Location Address'], 
            p['Last Known GPS'], p['Timestamp'], p['Battery Level'], "", "", "", "", "", "", "", ""
        ];
        sheet.appendRow(_cellRow_(row));   // __58_ (S3-5)
        _localColSet_(sheet, sheet.getLastRow(), ts);   // __47_ (R47)
        _audit_('handleResolvePost:new',workerName, sheet.getLastRow(), '', p['Alarm Status'], p['Alarm Status'], p.idempotencyKey, 'no open alarm row - new row appended');
    }

    // NEW: TRIGGER "ALL CLEAR" NOTIFICATIONS
    // This sends the Email and SMS to both emergency contacts immediately.
    // forceNotify=true bypasses the alertWasSent guard (which would wrongly suppress
    // All Clear because handleResolvePost has already updated the row to USER_SAFE).
    // It also skips the internal handleWorkerPost() call — already done above.
    // __45_ (F89-2): an All Clear only to the contacts who were alerted - none when nobody was.
    if (_hqAudience === 'none') {
        _audit_('handleResolvePost:no-alarm', workerName, '', '', '', p['Alarm Status'], p.idempotencyKey,
                'no contact was alerted for this visit - resolved, All Clear not sent');
        return;
    }
    handleSafetyResolution(p, true, _hqAudience, _stillMonitored);   // __53_: ONSITE - "still being monitored" wording
}
function handleWorkerPost(p) {
    if (p) delete p['Row Under Duress'];   // __73_ (backend S214R-F1): never taken from a post - set below from col K only
    // ── IDEMPOTENCY GUARD ────────────────────────────────────────────────────
    // The IndexedDB outbox on the worker device retries failed deliveries until
    // it receives an HTTP 200. Under no-cors mode the response is always opaque,
    // so the outbox cannot distinguish a genuine failure from a GAS redirect —
    // it retries conservatively. Without a dedup check a single alarm event
    // could produce multiple spreadsheet rows.
    //
    // Strategy: maintain a rolling set of the last 200 seen keys in a single
    // PropertiesService entry (JSON array, ~5 KB — well under the 9 KB limit).
    // Keys are only present when the worker app sends them; legacy payloads
    // without the field are passed through unchanged.
    //
    // A1 (session 72): the key is CHECKED here but only REGISTERED once the work
    // has completed (see _idemRegister_ calls below). If anything throws part-way,
    // doPost replies with an error, the outbox retries, and the retry is processed
    // instead of being discarded. Rare cost: a duplicate row if the throw happens
    // after the row write. A lost alert is never the cost.
    if (p.idempotencyKey && _idemSeen_(p.idempotencyKey)) {
        // Duplicate delivery — ack (doPost returns success) without writing to the sheet.
        console.log('Outbox dedup: discarding duplicate key ' + p.idempotencyKey);
        _audit_('handleWorkerPost:duplicate-ignored', p['Worker Name'], '', '', '', String(p['Alarm Status'] || ''), p.idempotencyKey,
                'a repeat of a post already saved - ignored');   // __69_ (F135-1)
        return;
    }
    // ── END IDEMPOTENCY GUARD ────────────────────────────────────────────────

    // ── TEST_ALERT FAST PATH ─────────────────────────────────────────────────
    // TEST_ALERT must never touch the Visits sheet. Writing it would overwrite the
    // open ARRIVED row's status, stranding the visit and blocking the next real
    // visit from correctly writing its address details.
    if (p['Alarm Status'] && p['Alarm Status'].includes('TEST_ALERT')) {
        const _tp = Object.assign({}, p);
        _sendOrQueue_('test-alert', function () { triggerAlerts(_tp, "TEST"); }); // __43_: after lock release
        _idemRegister_(p.idempotencyKey);
        return;
    }
    // ── END TEST_ALERT FAST PATH ─────────────────────────────────────────────

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName('Visits');
    const workerName = p['Worker Name'];
    const templateName = p['Template Name'] || "";
    const isNoteToSelf = (templateName.trim().toLowerCase() === 'note to self');
    const _statusAsSent = String(p['Alarm Status'] || '');   // __45_ (ledger): before any restore / merge rewrites it

    // __59_ (P2-6): a visit start whose idempotency key is already this worker's Visit ID (col AB) was saved before - its key
    // fell out of the 100-key window and the phone retried it late. Ack it, no second row (the second row carried the old due
    // time and alarmed the contacts before the extended one).
    if (['ARRIVED', 'TRAVELLING', 'PRE_VISIT'].indexOf(_statusAsSent) > -1 && p.idempotencyKey && sheet &&
        _visitIdTaken_(sheet, workerName, String(p.idempotencyKey))) {
        _audit_('handleWorkerPost:duplicate-start', workerName, '', '', '', _statusAsSent, p.idempotencyKey,
                'this visit start was already saved (its key is a Visit ID in col AB) - no second row');
        _idemRegister_(p.idempotencyKey);
        return;
    }

    let p1="", p2="", p3="", p4="", sig="";
    // __47_: a Note to Self is private - its photos and signature are not saved to Drive (they sat there link-shared and
    // were never removed). The email to the worker still carries them inline from the payload.
    if (!isNoteToSelf) {
        if(p['Photo 1']) p1 = saveImage(p['Photo 1'], workerName, false, templateName);   // __69_ (R31): the form name in the file name
        if(p['Photo 2']) p2 = saveImage(p['Photo 2'], workerName, false, templateName);
        if(p['Photo 3']) p3 = saveImage(p['Photo 3'], workerName, false, templateName);
        if(p['Photo 4']) p4 = saveImage(p['Photo 4'], workerName, false, templateName);
        if(p['Signature']) sig = saveImage(p['Signature'], workerName, true, templateName);
    }

    const ts = new Date();
    const _fixAt = _isRealFix_(p['Last Known GPS']) ? _fixTimeOf_(p['GPS Timestamp'], ts.getTime()) : null;   // __62_ (F126-4): or null
    const dateStr = _localCell_(ts);   // __47_ (R47): col B "22 Oct 2026, 3:16 pm" (text), set once at row creation
    let polishedNotes = p['Notes'] || "";
    const hasFormData = p['Visit Report Data'] && p['Visit Report Data'].length > 2;

    let distanceValue = p['Distance'] || ""; 

    if (hasFormData) {
        try {
            const reportObj = JSON.parse(p['Visit Report Data']);
            // __69_ (S180-2, S180-6): the AI Scribe moved to processFormEmail - after the lock, email only. The sheet keeps the notes.
            for (let key in reportObj) {
                if (String(key).charAt(0) === '_') continue;   // __69_ (S183-F1): a blank km answer read _distBreadcrumbs (the GPS point count)
                if (/(?:^|[^a-z])(?:km|kms|mil|miles?|mileage|dist|distances?|odo|odometers?)(?![a-z])/i.test(key)) {   // __70_ (S185R2-N6): whole words - not Family, Odour
                    let val = parseFloat(reportObj[key]);
                    if (!isNaN(val)) { distanceValue = val; break; }
                }
            }
        } catch(e) { console.error("Data Parsing Error: " + e); }
    }
    
    let existingVisitNotes = ''; // captured from matched row for use in triggerAlerts
    let _latestClosed = null;    // __42_ B4: the worker's latest row when it is closed
    let criticalBridgeSuppressed = false; // merge: server ladder already alerting for this visit
    let _wfMissDone = false;     // __50_ (R03): a missed welfare check was escalated by the welfare path (no Critical bridge)
    let _mergeMark = null;       // __43_: the phone-merged BREACH claim, marked '|SENT' once its alerts have gone
    let _idleMark = null;        // __63_ (BE1): step 1 of a no-visit alarm's repeats, marked '|SENT' once the alert has gone
    let _ledgerRow = null, _ledgerNew = false;   // __45_ (ledger): the Visits row this post wrote, and whether it was new
    // __44_ (Decision A / F87-3 / HANDOVER_84 item 2): a form record goes to the Forms tab and never writes the trip row.
    const _formRoute = isNoteToSelf ? null : _formRouteFor_(sheet, workerName, p);
    if (_formRoute) {
        _formsRecord_(ss, sheet, p, _formRoute, polishedNotes, distanceValue, sig, p1, p2, p3, p4);
    } else if (!isNoteToSelf) {
        if(!sheet) {
            sheet = ss.insertSheet('Visits');
            sheet.appendRow(["Timestamp", "Date", "Worker Name", "Worker Phone Number", "Emergency Contact Name", "Emergency Contact Number", "Emergency Contact Email", "Escalation Contact Name", "Escalation Contact Number", "Escalation Contact Email", "Alarm Status", "Notes", "Location Name", "Location Address", "Last Known GPS", "GPS Timestamp", "Battery Level", "Photo 1", "Distance (km)", "Visit Report Data", "Anticipated Departure Time", "Signature", "Photo 2", "Photo 3", "Photo 4"]);
        }
        
        let rowUpdated = false;
        const lastRow = sheet.getLastRow();
        const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
        const distColIdx = headers.indexOf("Distance (km)");

        // CRITICAL: ARRIVED and TRAVELLING always start a fresh row.
        // Never match an existing open row — doing so would contaminate a previous
        // visit's row with data from a new session. handleResolvePost() is responsible
        // for closing all open rows when a worker declares safe; any open row remaining
        // at this point is stale and must not be reused.
        // PRE_VISIT always creates a fresh row — never updates a stale open row.
        // Without this, PRE_VISIT silently overwrites an old abandoned row elsewhere
        // in the sheet and the pre-visit photo never appears at the bottom.
        const isNewVisit = (p['Alarm Status'] === 'ARRIVED' || p['Alarm Status'] === 'TRAVELLING' || p['Alarm Status'] === 'PRE_VISIT');

        if (lastRow > 1 && !isNewVisit) {
            // __59_ (P2-8): the shared row finder - the worker's latest row (whole sheet, records skipped, newest col A time).
            // Before: the last 51 rows and an exact name, so a busy sheet or "Rusty " lost the visit.
            const _lrW = _latestRowFor_(sheet, workerName, _readWidth_(sheet));
            const startRow = _lrW ? _lrW.row : 2;
            // A14 (session 72): read through col U. Reading only A-K left rowData[11] (Notes)
            // undefined, so alerts never saw [CRITICAL_TIMING] or travel tags - the Critical
            // Timing bridge alert went out as an amber "OVERDUE - MISSED CHECK-IN" at
            // 'high' priority (confirmed on device 13 Oct 2026). Col U = due time (merge below).
            // __42_: read through col AA (ladder memory) for the Critical Timing merge check.
            const data = _lrW ? [_lrW.data] : [];   // __59_: only the latest row (read through col AE)
            for (let i = data.length - 1; i >= 0; i--) {
                const rowData = data[i];
                if (rowData) {   // __59_: the finder matched the name (was: rowData[2] === workerName)
                    const status = String(rowData[10]);
                    // __42_ B4: PRE_VISIT / DATA_ENTRY_ONLY rows are records, not visit rows - look past them.
                    if (status.includes('PRE_VISIT') || status.includes('DATA_ENTRY_ONLY')) continue;
                    // ONE-ROW-PER-VISIT: USER_SAFE_CONFIRMED is treated as open when the
                    // incoming payload is DEPARTED — the worker confirmed safe, then submitted
                    // their report. Both events must land on the same row. For all other
                    // incoming statuses, USER_SAFE_CONFIRMED is treated as closed (prevents
                    // GPS pulses or OVERDUE payloads reopening a resolved row).
                    const incomingIsDeparted = (p['Alarm Status'] || '').includes('DEPARTED');
                    const isClosed = status.includes('DEPARTED') || status.includes('COMPLETED') || status.includes('DATA_ENTRY_ONLY') || status.includes('PRE_VISIT') || (status.includes('USER_SAFE') && !incomingIsDeparted);
                    
                    if (!isClosed) {
                        const targetRow = startRow + i;
                        sheet.getRange(targetRow, 1).setValue(ts.toISOString());
                        _localColSet_(sheet, targetRow, ts);   // __47_ (R47): col AC
                        _lastHeardSet_(sheet, targetRow, ts);  // __49_ (R60): col AF - the phone was heard (any status)
                        _trailPost_(rowData[VISIT_ID_COL - 1], p['Alarm Status'], status, rowData[11], p['Last Known GPS'], _fixAt || ts);   // __61_ (S114-D1); __62_ (F126-4) fix time
                        // Guard col K against downgrades.
                        // HIGH_SEVERITY statuses (EMERGENCY, PANIC, DURESS, OVERDUE ALARM) must
                        // never be overwritten by lower-priority statuses (OVERDUE, ALARM_GPS_PULSE).
                        // triggerEscalation() updates the existing row in place (one-row-per-visit);
                        // subsequent GPS pulses must not clobber the escalation status it wrote.
                        //
                        // A6 (session 72): severity ranking replaces the old LOW_PRIORITY list,
                        // which only blocked OVERDUE and ALARM_GPS_PULSE. Routine posts (LOW BATTERY,
                        // WELFARE_OK, MID_VISIT_UPDATE, ON SITE, VEHICLE_CHECK_COMPLETED,
                        // PROCEDURES_UPDATED, TEST_ALERT, plain OVERDUE) can no longer overwrite an
                        // alarm. Only a clearing status (USER_SAFE*, EXTENDED, DEPARTED, COMPLETED)
                        // or an equal/higher alarm may replace one. Needed now that the worker
                        // outbox can send an alarm ahead of older routine records.
                        //
                        // CRITICAL TIMING MERGE (session 72, Russell): the phone posts OVERDUE ALARM
                        // with Critical Timing at the due time. Once the due time has passed, record it
                        // as ladder step 1 (EMERGENCY - CRITICAL TIMING BREACH) so checkOverdueVisits()
                        // continues with REPEAT at due + 5 and FINAL NOTICE at due + 10 instead of
                        // sending a second step-1 alert a minute later. If the server ladder has already
                        // started (col K holds a CRITICAL TIMING step), this post neither alerts nor
                        // touches col K - otherwise a late phone post would reset the ladder.
                        // Before the due time, a Critical Timing OVERDUE ALARM is a missed welfare
                        // check and is left unchanged.
                        const _origIncoming = String(p['Alarm Status'] || ''); // __38_: as sent, before any merge
                        let _mergedBreachDue = null; // __38_: due time of a phone-merged BREACH (ladder memory)
                        if ((p['Alarm Status'] || '').toUpperCase().includes('OVERDUE ALARM') && p['Critical Timing'] === 'true') {
                            const _rowDue = new Date(rowData[20]);
                            // __42_ (B1): col K CRITICAL TIMING step OR col AA step 1+ for this due time.
                            const _ladderStarted = _ladderStartedFor_(rowData[10], rowData[LADDER_MEM_COL - 1], rowData[20]);
                            if (_ladderStarted) {
                                criticalBridgeSuppressed = true;
                            } else if (!isNaN(_rowDue.getTime()) && ts >= _rowDue) {
                                p['Alarm Status'] = 'EMERGENCY - CRITICAL TIMING BREACH';
                                _mergedBreachDue = _rowDue;
                            }
                        }
                        // __42_ B2: a PIN clear is an event, not an end. USER_SAFE_CONFIRMED on a visit row
                        // (readable due time in col U) restores the visit status and leaves the row OPEN, so
                        // checkOverdueVisits still escalates at the due time if the worker never departs.
                        // Outside a visit (no due time) it closes the row as before.
                        let _pinClearNote = '';
                        if (_origIncoming.toUpperCase().includes('USER_SAFE')) {
                            const _clrDue = new Date(rowData[20]);
                            const _clrTime = _fmtLocal_(ts, 'h:mm:ss a');   // __47_ (R46): am/pm
                            if (rowData[20] && !isNaN(_clrDue.getTime())) {
                                const _restored = String(rowData[11] || '').includes('Travel to') ? 'TRAVELLING' : 'ARRIVED';
                                p['Alarm Status'] = _restored;
                                _pinClearNote = 'pin-clear: restored to ' + _restored + ', row stays open';
                            } else {
                                _pinClearNote = 'pin-clear: no visit due time - row closed';
                            }
                            polishedNotes = '[PIN CLEAR ' + _clrTime + '] ' + (polishedNotes || 'Worker confirmed safe via PIN entry.');
                        }
                        const _existingStatus = String(rowData[10]).toUpperCase();
                        const _incomingStatus = (p['Alarm Status'] || '').toUpperCase();
                        const _existingRank   = _alarmRank_(_existingStatus);
                        if (_existingRank === 5) p['Row Under Duress'] = 'true';   // __72_ (S211-D2): read by triggerAlerts (overdue alerts only)
                        const _existingIsHigh = _existingRank >= 2;
                        // __73_ (S218-F1, S218-D1): while col K holds a DURESS only a PIN clear (or HQ) ends it. An Extend, End visit or
                        // Completed from the phone is recorded (notes, report, position) but col K and the due time stay, so the alerts go on.
                        const _duressHold = _existingRank === 5 && !_pinClearNote && ['EXTENDED', 'DEPARTED', 'COMPLETED'].some(s => _incomingStatus.includes(s));
                        if (_duressHold) polishedNotes = '[DURESS STILL OPEN ' + _fmtLocal_(ts, 'h:mm:ss a') + ' - ' + _incomingStatus.trim() + ' from the phone did not clear it] ' + (polishedNotes || '');
                        const _incomingClears = !_duressHold && (!!_pinClearNote || ['USER_SAFE', 'EXTENDED', 'DEPARTED', 'COMPLETED'].some(s => _incomingStatus.includes(s)));
                        const _incomingIsLow  = !_incomingClears && _alarmRank_(_incomingStatus) < _existingRank;
                        const _isGpsPulse     = _incomingStatus.includes('ALARM_GPS_PULSE');
                        // __45_ (F89-4): a standard OVERDUE ALARM queued before a PIN clear or extend can land after it, carrying
                        // the earlier due time. It alerts nobody (the checker owns standard escalation), so it must not write
                        // col K over the restored status. Critical Timing posts are not affected (alarm lane, in order).
                        const _staleAlarm     = _origIncoming.toUpperCase().includes('OVERDUE ALARM') && p['Critical Timing'] !== 'true' &&
                                                _isEarlierDue_(p['Anticipated Departure Time'], rowData[20]);
                        // __44_ (item 8): OVERDUE / LOW BATTERY / WELFARE_OK never write col K on an existing row.
                        const _isRoutineNoK   = ROUTINE_NO_K_STATUSES.indexOf(_incomingStatus.trim()) > -1;
                        // __50_ (R03): a missed welfare check - WELFARE_MISSED (worker __24_), or an old phone's OVERDUE ALARM before
                        // the due time while welfare checks are On. Col K is written by the ladder step (_welfareMissFromPhone_), not here.
                        const _wfMiss         = !_pinClearNote && !criticalBridgeSuppressed && !_staleAlarm && _welfareMissPost_(_origIncoming, p, rowData, ts);
                        if (_wfMiss) polishedNotes = '[WELFARE MISSED ' + _fmtLocal_(ts, 'h:mm:ss a') + '] ' + (polishedNotes || '');
                        if (ROUTINE_NOTE_TAG.indexOf(_incomingStatus.trim()) > -1) {
                            polishedNotes = '[' + _incomingStatus.trim() + ' ' + _fmtLocal_(ts, 'h:mm:ss a') + '] ' + (polishedNotes || '');   // __47_ (R46)
                        }
                        // ALARM_GPS_PULSE must never update col K — it is a location-only update.
                        // Writing ALARM_GPS_PULSE to col K replaces TRAVELLING, causing the monitor's
                        // processWorkers to see an unrecognised status in neither JOURNEY_START_STATUSES
                        // nor JOURNEY_CLOSED_STATUSES — the journey enters limbo and the worker
                        // disappears from the map. All other non-pulse payloads: guard against
                        // HIGH_SEVERITY downgrades only.
                        if (!_isGpsPulse && !_isRoutineNoK && !_wfMiss && !_staleAlarm && !criticalBridgeSuppressed && !(_existingIsHigh && _incomingIsLow)) {
                            sheet.getRange(targetRow, 11).setValue(_cell_(p['Alarm Status']));   // __58_ (S3-5)
                            _audit_(_pinClearNote ? 'handleWorkerPost:pin-clear' : 'handleWorkerPost', workerName, targetRow, rowData[10], p['Alarm Status'], _origIncoming, p.idempotencyKey,
                                    _mergedBreachDue ? 'Critical Timing merge: OVERDUE ALARM recorded as BREACH' : _pinClearNote);
                            // __38_: a phone-merged BREACH is ladder step 1 for this due time.
                            if (_mergedBreachDue) {
                                const _cv = _ladderMemClaim_(sheet, targetRow, _mergedBreachDue, 1, 'handleWorkerPost:merge', workerName);
                                if (_cv) _mergeMark = { rowNum: targetRow, worker: workerName, claimVal: _cv };
                            }
                        } else if (!_isGpsPulse) {
                            _audit_(_duressHold ? 'handleWorkerPost:duress-kept' : _wfMiss ? 'handleWorkerPost:welfare-miss' : _staleAlarm ? 'handleWorkerPost:stale-alarm' : _isRoutineNoK ? 'handleWorkerPost:k-kept' : 'handleWorkerPost:skip', workerName, targetRow, rowData[10], '', _origIncoming, p.idempotencyKey,
                                    _duressHold ? 'DURESS open - ' + _incomingStatus.trim() + ' from the phone does not clear it; col K and the due time kept (S218-D1)'
                                    : _wfMiss ? 'missed welfare check - col K is written by the ladder step (R03)'
                                    : _staleAlarm ? 'standard OVERDUE ALARM for an earlier due time - col K not written (F89-4)'
                                    : _isRoutineNoK ? 'routine status - col K not written (item 8)'
                                    : criticalBridgeSuppressed ? 'Critical Timing ladder already started - col K not written'
                                                             : 'A6 guard - lower-severity status not written over an alarm');
                        }
                        // __72_ (S211-N1): col K kept a higher alarm (DURESS, PANIC, SOS), so the claim above did not run and the ladder
                        // sent step 1 a second time. Claim it here; a failed claim leaves _mergeMark null and the ladder sends it (a duplicate
                        // beats a miss). Never together with the claim above: that branch needs !(_existingIsHigh && _incomingIsLow).
                        if (_mergedBreachDue && _existingIsHigh && _incomingIsLow) {
                            const _cv72 = _ladderMemClaim_(sheet, targetRow, _mergedBreachDue, 1, 'handleWorkerPost:merge-k-kept', workerName);
                            if (_cv72) _mergeMark = { rowNum: targetRow, worker: workerName, claimVal: _cv72 };
                        }
                        // __43_ (F86-8): 0 km is a real value (a stationary trip). The falsy check used to skip it.
                        if (distanceValue !== '' && distanceValue !== null && distanceValue !== undefined && distColIdx > -1) sheet.getRange(targetRow, distColIdx + 1).setValue(_cell_(distanceValue));
                        if (polishedNotes && polishedNotes !== rowData[11]) {
                             const oldNotes = sheet.getRange(targetRow, 12).getValue();
                             if (!oldNotes.includes(polishedNotes)) sheet.getRange(targetRow, 12).setValue(_cell_((oldNotes + "\n" + polishedNotes).trim()));
                        }
                        // __40_: ignore a 'no fix' position so it cannot overwrite a real one already in col O.
                        const _gpsIn = (p['Last Known GPS'] || '').toString().replace(/\s+/g, '');
                        if (_gpsIn && _gpsIn !== '0,0' && _gpsIn !== '0.0,0.0') {
                            sheet.getRange(targetRow, 15).setValue(_cell_(p['Last Known GPS'])); // col O: Last Known GPS
                            sheet.getRange(targetRow, 16).setValue((_fixAt || ts).toISOString());    // col P: GPS Timestamp (__62_ F126-4: the fix time)
                        }
                        // __63_ (BE1, BE2): an alarm post on a row with no due time starts the repeats; the first real position
                        // after an alarm alert sent without one goes to the contacts once. Never throws.
                        _idleMark = _alarmPostHooks_(sheet, targetRow, rowData, p, ts, _incomingClears, _fixAt);
                        if (p['Visit Report Data']) sheet.getRange(targetRow, headers.indexOf("Visit Report Data") + 1).setValue(_cell_(p['Visit Report Data']));
                        const deptCol = headers.indexOf("Anticipated Departure Time");
                        // __42_ B3: on an existing row the due time only moves LATER (extend, PIN clear after due).
                        // A post queued on the phone before the change still carries the old due time; letting it
                        // write col U would put the ladder back on the old due time.
                        if (_duressHold && p['Anticipated Departure Time'] && deptCol > -1) {   // __73_ (S218-D1): the alerts are not put back
                            _audit_('handleWorkerPost:due-kept', workerName, targetRow, '', '', _origIncoming, p.idempotencyKey,
                                    'DURESS open - the due time in this post was not applied; col U kept at ' + String(rowData[20]));
                        } else if (p['Anticipated Departure Time'] && deptCol > -1) {
                            const _newDue = new Date(p['Anticipated Departure Time']);
                            const _oldDue = new Date(rowData[20]);
                            if (!isNaN(_newDue.getTime()) && !isNaN(_oldDue.getTime()) && rowData[20] && _newDue.getTime() < _oldDue.getTime() - 1000) {
                                _audit_('handleWorkerPost:due-kept', workerName, targetRow, '', '', _origIncoming, p.idempotencyKey,
                                        'post carried an earlier due time ' + _newDue.toISOString() + ' - col U kept at ' + _oldDue.toISOString());
                            } else {
                                sheet.getRange(targetRow, deptCol + 1).setValue(_cell_(p['Anticipated Departure Time']));
                            }
                        }
                        // Write Drive file links for photos and signature
                        const p1Col  = headers.indexOf("Photo 1");
                        const sigCol = headers.indexOf("Signature");
                        const p2Col  = headers.indexOf("Photo 2");
                        const p3Col  = headers.indexOf("Photo 3");
                        const p4Col  = headers.indexOf("Photo 4");
                        if (p1  && p1Col  > -1) sheet.getRange(targetRow, p1Col  + 1).setValue(p1);
                        if (sig && sigCol > -1) sheet.getRange(targetRow, sigCol + 1).setValue(sig);
                        if (p2  && p2Col  > -1) sheet.getRange(targetRow, p2Col  + 1).setValue(p2);
                        if (p3  && p3Col  > -1) sheet.getRange(targetRow, p3Col  + 1).setValue(p3);
                        if (p4  && p4Col  > -1) sheet.getRange(targetRow, p4Col  + 1).setValue(p4);
                        // __50_ (R03): a reported miss escalates now (one round: claimed in col AA); a WELFARE_OK or a PIN clear sets the
                        // next welfare time and, after a miss, ends the escalation. If the welfare path cannot act, the post is
                        // recorded in col K as before and the old Critical Timing bridge stays on (fail safe).
                        if (_wfMiss) {
                            _wfMissDone = _welfareMissFromPhone_(sheet, targetRow, workerName, ts, _origIncoming);
                            if (!_wfMissDone) {
                                sheet.getRange(targetRow, 11).setValue(_cell_(p['Alarm Status']));
                                _audit_('welfare:fallback', workerName, targetRow, rowData[10], p['Alarm Status'], _origIncoming, p.idempotencyKey,
                                        'welfare path could not start an escalation - col K written as before');
                            }
                        } else if (_incomingStatus.trim() === 'WELFARE_OK') {
                            _welfareOk_(sheet, targetRow, rowData, p, ts, workerName);
                        } else if (_pinClearNote.indexOf('restored') > -1) {
                            _welfareAfterPinClear_(sheet, targetRow, rowData, ts, workerName);
                        } else if (_incomingStatus.trim() === 'EXTENDED' && !_duressHold) {   // __73_ (S218-D1)
                            _welfareAfterExtend_(sheet, targetRow, rowData, ts, workerName);   // __51_ (F102-1)
                        }
                        existingVisitNotes = String(rowData[11] || '');
                        rowUpdated = true;
                        _ledgerRow = targetRow;   // __45_ (ledger)
                        break;
                    }
                    // __42_ B4 (F79-1): only the worker's LATEST row counts. It is closed, so stop here -
                    // never walk back to an older open row (that is how row 74's data could land on a
                    // stale visit). What happens next is decided below (straggler or new row).
                    _latestClosed = { row: startRow + i, status: status, due: rowData[20] };
                    break;
                }
            }
        }

        // __42_ B4: a routine post (GPS pulse, plain OVERDUE...) arriving after the visit closed, carrying
        // that visit's due time, is a straggler: Audit only, no new row. A different or missing due time
        // still creates a row as before (rescue path if the visit-start record was lost).
        if (!rowUpdated && _latestClosed && !hasFormData &&
            STRAGGLER_STATUSES.indexOf(String(p['Alarm Status'] || '').trim().toUpperCase()) > -1 &&
            _sameDue_(p['Anticipated Departure Time'], _latestClosed.due)) {
            _audit_('handleWorkerPost:straggler', workerName, _latestClosed.row, _latestClosed.status, '', p['Alarm Status'], p.idempotencyKey,
                    'latest row is closed and this post carries its due time - no new row');
            _idemRegister_(p.idempotencyKey);
            return;
        }

// Ensure these fallbacks are in your backend script to catch the frontend keys
const emgPhone = p['Emergency Contact Number'] || p['Emergency Contact Phone'] || "";
const escPhone = p['Escalation Contact Number'] || p['Escalation Contact Phone'] || "";

// __63_ (BE3): a new visit started while the worker's latest row is an open alarm with no due time - HQ told, note on that row
if (!rowUpdated && isNewVisit && _statusAsSent !== 'PRE_VISIT') _newVisitBehindAlarm_(sheet, workerName, p, ts);
if (!rowUpdated) {
    const row = [
        ts.toISOString(), 
        dateStr, 
        workerName,
        _txt_(p['Worker Phone Number']),   // __46_ (R38): phone cells as text, so Sheets keeps the leading 0
        p['Emergency Contact Name'],
        _txt_(emgPhone), // FIXED: Maps frontend 'Phone' to backend 'Number'
        p['Emergency Contact Email'],
        p['Escalation Contact Name'],
        _txt_(escPhone), // FIXED: Maps frontend 'Phone' to backend 'Number'
        p['Escalation Contact Email'], 
        p['Alarm Status'], 
        polishedNotes, 
        p['Location Name'], 
        p['Location Address'], 
        p['Last Known GPS'], 
        _fixAt ? _fixAt.toISOString() : p['Timestamp'],   // col P: __62_ (F126-4) the fix time, else the post's Timestamp as before
        p['Battery Level'], 
        p1, 
        distanceValue, 
        p['Visit Report Data'], 
        p['Anticipated Departure Time'], 
        sig, 
        p2, 
        p3, 
        p4
    ];
    sheet.appendRow(_cellRow_(row));   // __58_ (S3-5)
    const _vid61 = String(p.idempotencyKey || '') || _visitIdNew_(sheet.getLastRow());
    _visitIdSet_(sheet, sheet.getLastRow(), _vid61);   // __44_: col AB
    _localColSet_(sheet, sheet.getLastRow(), ts);   // __47_ (R47): col AC
    _lastHeardSet_(sheet, sheet.getLastRow(), ts);  // __49_ (R60): col AF
    _trailPost_(_vid61, p['Alarm Status'], '', polishedNotes, p['Last Known GPS'], _fixAt || ts);   // __61_ (S114-D1); __62_ (F126-4) fix time
    _audit_('handleWorkerPost:new', workerName, sheet.getLastRow(), '', p['Alarm Status'], p['Alarm Status'], p.idempotencyKey, 'new row');
    _welfareArm_(sheet, sheet.getLastRow(), p, ts);   // __50_ (R03): col AD when welfare checks are On for this visit
    _ledgerRow = sheet.getLastRow(); _ledgerNew = true;   // __45_ (ledger)
    _idleMark = _alarmPostNewRow_(sheet, sheet.getLastRow(), p, ts, workerName);   // __63_ (BE1, BE2): never throws
}
        // __45_ (Forms ledger): every post that carries report data also gets a Forms row, so Forms holds every report
        // (filter by Template). The Visits row above is written exactly as before (Travel Report / Monthly Stats read it).
        if (hasFormData && _ledgerRow) _formsLedger_(ss, sheet, p, _statusAsSent, _ledgerRow, _ledgerNew, polishedNotes, distanceValue, sig, p1, p2, p3, p4);
    }

    _rfInvalidate_();   // __59_: Visits may have changed - the next finder call reads afresh
    updateStaffStatus(p);
    if(hasFormData) {
        try {
            const reportObj = JSON.parse(p['Visit Report Data']);
            const _fp = Object.assign({}, p), _fNotes = polishedNotes;
            try { _fp['_lastKnownGps'] = _formsGps_(sheet, _ledgerRow, p); } catch (_) {}   // __47_ (R39)
            _sendOrQueue_('form-email', function () {   // __43_: after lock release
                try { processFormEmail(_fp, reportObj, _fNotes, p1, p2, p3, p4, sig); } catch (e2) { console.error("Email Error: " + e2); }
            });
        } catch(e) { console.error("Email Error: " + e); }
    }

    // OVERDUE ALARM is intentionally excluded here — checkOverdueVisits() is the sole
    // authority for firing escalation alerts (dead-man's switch principle). The worker
    // sending OVERDUE ALARM updates col K for sheet state only; the backend reads that
    // state independently and decides when to escalate.
    if (criticalBridgeSuppressed) {
        console.log('Critical Timing bridge: server ladder already started for ' + workerName + ' - no extra alert.');
    } else if(p['Alarm Status'].includes("EMERGENCY") || p['Alarm Status'].includes("PANIC") || p['Alarm Status'].includes("DURESS")) {
        p['Visit Notes'] = p['Visit Notes'] || existingVisitNotes;
        _queueImmediateAlert_(p, _mergeMark || _idleMark);   // __43_: sent after the lock is released; __63_ (BE1) step 1 marked SENT
    } else if (p['Alarm Status'].includes("OVERDUE ALARM") && p['Critical Timing'] === 'true' && !_wfMissDone) {   // __50_: not after a welfare miss
        // Critical timing OVERDUE ALARM — fire ntfy immediately via the doPost execution context,
        // which can reach ntfy.sh. Standard (non-critical) OVERDUE ALARM escalation continues to
        // rely solely on checkOverdueVisits() (dead-man's switch principle preserved).
        // Pass the existing row's visit notes so isCriticalTiming is correctly detected
        // inside triggerAlerts — the worker payload does not carry Visit Notes.
        p['Visit Notes'] = p['Visit Notes'] || existingVisitNotes;
        _queueImmediateAlert_(p, null);         // __43_: sent after the lock is released
    }

    // A1: register the idempotency key only now that the row, emails and alerts are done.
    _idemRegister_(p.idempotencyKey);
}

/**
 * __43_: queue an IMMEDIATE alert (a snapshot of the payload, so later changes to p cannot alter it). When the alert is
 * the phone-merged Critical Timing BREACH, its col AA claim is marked '|SENT' afterwards.
 */
function _queueImmediateAlert_(p, mergeMark) {
    const _ap = Object.assign({}, p);
    _sendOrQueue_('alerts', function () {
        triggerAlerts(_ap, "IMMEDIATE");
        if (mergeMark) _withShortLock_('mark-sent', function (got) {
            if (!got) return; // left unsent: the checker re-sends it after 3 minutes (a duplicate beats a miss)
            const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
            if (sh) _ladderMarkSent_(sh, mergeMark);
        });
    });
}

/**
 * A1 - has this outbox idempotency key already been fully processed? __69_ (C1-lite, S183-F5): the 500 short hashes in
 * IDEM_KEYS_V2 first, then the old 100-key list IDEM_KEYS_V1 (read only, never written again). Fails open - a duplicate row
 * is better than a dropped event.
 */
function _idemSeen_(key) {
    if (!key) return false;
    try {
        const v2 = String(sp.getProperty(IDEM_V2_KEY) || '');
        if (v2 && (',' + v2 + ',').indexOf(',' + _idemHash_(key) + ',') > -1) return true;
    } catch (e) { console.warn('IDEM V2 read failed: ' + e); }
    try {
        const seen = JSON.parse(sp.getProperty('IDEM_KEYS_V1') || '[]');
        return seen.includes(key);
    } catch (e) {
        console.warn('IDEM read failed: ' + e);
        return false; // fail open - a duplicate row is better than a dropped event
    }
}

/**
 * A1 - record an idempotency key AFTER the work succeeds. Called inside the
 * doPost script lock only. Rolling window of 100 keys (~5 KB, under the 9 KB limit).
 */
function _idemRegister_(key) {
    if (!key) return;
    if (_DEFER) { _DEFER.keys.push(key); return; } // __43_: doPost registers it after the sends (_idemRegisterNow_)
    _idemRegisterNow_(key);
}

function _idemRegisterNow_(key) {
    if (!key) return;
    try {
        // __69_ (C1-lite): a short hash per key, the newest 500 kept (about 6 KB, under the 9 KB limit). V1 is no longer written.
        const h = _idemHash_(key);
        const cur = String(sp.getProperty(IDEM_V2_KEY) || '');
        const list = cur ? cur.split(',') : [];
        if (list.indexOf(h) > -1) return;
        list.push(h);
        if (list.length > IDEM_V2_MAX) list.splice(0, list.length - IDEM_V2_MAX);
        sp.setProperty(IDEM_V2_KEY, list.join(','));
    } catch (e) { console.warn('IDEM register failed: ' + e); }
}
/**
 * A6 - severity rank of a col K status. 0 = routine. Higher may replace lower.
 * DURESS 5 > PANIC/SOS 4 > EMERGENCY 3 > OVERDUE ALARM / OVERDUE - tiers 2.
 * Plain 'OVERDUE' (worker pulse) and ALARM_GPS_PULSE are routine (0).
 */
function _alarmRank_(statusUpper) {
    const s = (statusUpper || '').toString().toUpperCase();
    if (s.includes('ALARM_GPS_PULSE')) return 0;
    if (s.includes('DURESS')) return 5;
    if (s.includes('PANIC') || s.includes('SOS')) return 4;
    if (s.includes('EMERGENCY')) return 3;
    if (s.includes('OVERDUE ALARM') || s.includes('OVERDUE -') || s.includes('WELFARE_MISSED')) return 2;   // __50_: WELFARE_MISSED
    return 0;
}

function processFormEmail(p, reportObj, polishedNotes, p1, p2, p3, p4, sig) {
    const templateName = p['Template Name'] || "";
    if (!templateName) return;
    
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tSheet = ss.getSheetByName('Templates');
    const safeTName = templateName.trim().toLowerCase();
    
    let recipientEmail = "";
    let _aiCell = '', _aiHdr = '';   // __69_ (S180-2): Templates column AJ "AI Scribe" for this form, and its heading
    
    // Audit Fix: Mandatory Worker Routing for Private Notes
    if (safeTName === 'note to self') {
        recipientEmail = p['Worker Email']; 
    } else if (tSheet) {
        const tData = tSheet.getDataRange().getValues();
        for (let i = 1; i < tData.length; i++) {
            if (tData[i][1] && tData[i][1].toString().trim().toLowerCase() === safeTName) {
                recipientEmail = tData[i][3]; 
                _aiCell = tData[i][35]; _aiHdr = tData[0][35];   // __69_ (S180-2): column AJ
                break;
            }
        }
    }
    
    if (!recipientEmail || !recipientEmail.includes('@')) {
        console.warn("No valid recipient found for email routing.");
        return;
    }
    // __69_ (S180-2, S180-5, S180-6, R14): the AI Scribe - after the lock, email only, and only when every rule in _aiScribeFor_ holds.
    const _ai = _aiScribeFor_(p, reportObj, polishedNotes, safeTName, _aiCell, _aiHdr);   // { text } or null; never throws

    const inlineImages = {};
    const imgTags = [];
    const processImg = (key, cidName, title) => {
        if (p[key] && p[key].length > 100) { 
            const blob = dataURItoBlob(p[key]);
            if (blob) {
                inlineImages[cidName] = blob;
                imgTags.push(`<div style="margin-bottom: 20px;"><p style="font-size:12px;font-weight:bold;">${title}</p><img src="cid:${cidName}" style="max-width:100%;border-radius:8px;"></div>`);
            }
        }
    };

    processImg('Photo 1', 'photo1', 'Attachment 1');
    processImg('Photo 2', 'photo2', 'Attachment 2');
    processImg('Photo 3', 'photo3', 'Attachment 3');
    processImg('Photo 4', 'photo4', 'Attachment 4');
    
    if (p['Signature']) {
        const sigBlob = dataURItoBlob(p['Signature']);
        if (sigBlob) inlineImages['signature'] = sigBlob;
    }

    // GPS map link — validate before using (no 0,0, no near-zero noise)
    let mapHtml = "";
    const rawGps  = (p['Last Known GPS'] || '').toString().trim();
    const gpsParts = rawGps.split(',');
    const gpsLat   = parseFloat(gpsParts[0]);
    const gpsLng   = parseFloat(gpsParts[1]);
    const hasValidGps = gpsParts.length === 2
        && !isNaN(gpsLat) && !isNaN(gpsLng)
        && Math.abs(gpsLat) > 0.001
        && Math.abs(gpsLng) > 0.001
        && Math.abs(gpsLat) <= 90
        && Math.abs(gpsLng) <= 180;
    if (hasValidGps) {
        const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(rawGps)}`;
        mapHtml = `
        <div style="margin-top:20px; padding:15px; background:#f0f7ff; border-radius:8px; border:1px solid #cfe2ff; text-align:center;">
            <p style="margin:0 0 10px 0; font-size:11px; font-weight:800; color:#1e40af; text-transform:uppercase;">📍 Visit Location Intelligence</p>
            <a href="${mapUrl}" style="display:inline-block; padding:12px 24px; background:#1e40af; color:#ffffff; text-decoration:none; border-radius:6px; font-weight:bold;">View Location on Google Maps</a>
        </div>`;
    } else if (/^Last known GPS: /.test(String(p['_lastKnownGps'] || ''))) {
        // __47_ (R39): no fix in the post - the visit record's last known position, labelled as such.
        const _lk = String(p['_lastKnownGps']).replace(/^Last known GPS: /, '').trim();
        const _lkUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(_lk)}`;
        mapHtml = `
        <div style="margin-top:20px; padding:15px; background:#f0f7ff; border-radius:8px; border:1px solid #cfe2ff; text-align:center;">
            <p style="margin:0 0 10px 0; font-size:11px; font-weight:800; color:#1e40af; text-transform:uppercase;">📍 Last known GPS (from the visit record)</p>
            <p style="margin:0 0 10px 0; font-size:12px; color:#374151;">The phone had no GPS fix when this was sent. This is the last position the visit record holds: ${_h_(_lk)}</p>
            <a href="${_lkUrl}" style="display:inline-block; padding:12px 24px; background:#1e40af; color:#ffffff; text-decoration:none; border-radius:6px; font-weight:bold;">View Last Known Position</a>
        </div>`;
    }

    let subject = (safeTName === 'note to self') ? `[PRIVATE] Note to Self` : `[${templateName}] - ${p['Worker Name']}`;
    let html = `<div style="font-family:Arial,sans-serif;padding:20px;max-width:600px;border:1px solid #eee;border-radius:12px;background-color:#ffffff;color:#333;">
        <h2 style="color:#1e40af;margin-top:0;">${_h_(templateName)}</h2>
        <p style="color:#666;font-size:12px;">Worker: ${_h_(p['Worker Name'])} | Sent: ${_fmtLocal_(new Date(), 'dd/MM/yyyy, h:mm:ss a')}</p>
        <hr style="border:0;border-top:1px solid #eee;margin:20px 0;">
        
        ${_ai ? _aiEmailBlock_(_ai.text) : ''}<div style="background:#f9fafb;padding:15px;border-radius:8px;margin-bottom:20px;border-left:4px solid #1e40af;">
            <p style="white-space:pre-wrap;margin:0;font-size:14px;line-height:1.6;">${_h_(polishedNotes)}</p>
        </div>
        
        <table style="width:100%;border-collapse:collapse;margin-bottom:20px;">
            <tbody>`;
        
    // Skip fields rendered separately (signature, GPS) and raw data-URI blobs
    const skipKeys = new Set(['Signature', 'GPS', 'Last Known GPS', 'Photo 1', 'Photo 2', 'Photo 3', 'Photo 4']);
    for (const [key, value] of Object.entries(reportObj)) {
        if (skipKeys.has(key)) continue;
        if (String(key).charAt(0) === '_') continue;   // __69_ (S180-3, S132-2): internal fields (distance evidence, the route) stay in the sheet
        if (typeof value === 'string' && value.startsWith('data:')) continue;
        html += `<tr style="border-bottom:1px solid #f3f4f6;"><td style="padding:8px 0;font-size:13px;color:#6b7280;width:40%;">${_h_(key)}</td><td style="padding:8px 0;font-size:13px;font-weight:600;color:#111827;">${_h_(`${value}`)}</td></tr>`   // __61_ (F118-1);
    }
    
    html += `</tbody></table>
        ${mapHtml} 
        <div style="margin-top:25px;">${imgTags.join('')}</div>
        ${p['Signature'] ? '<div style="margin-top:20px;padding-top:20px;border-top:1px solid #eee;"><p style="font-size:11px;color:#999;text-transform:uppercase;">Digital Signature</p><img src="cid:signature" style="max-height:80px;"></div>' : ''}
    </div>`;

    MailApp.sendEmail({ to: recipientEmail, subject: subject, htmlBody: html, inlineImages: inlineImages });

    // Privacy Purge for Private Notes
    if (p['autoDelete'] === 'true' && safeTName === 'note to self') {
        const fileUrls = [p1, p2, p3, p4, sig];
        fileUrls.forEach(url => {
            if (url && url.includes('id=')) {
                try { DriveApp.getFileById(url.split('id=')[1]).setTrashed(true); } catch(e) {}
            }
        });
    }
}

function dataURItoBlob(dataURI) {
    try {
        if (!dataURI) return null;
        let contentType = 'image/jpeg';
        let base64Data = dataURI;

        if (dataURI.includes('base64,')) {
            const parts = dataURI.split(',');
            if (parts.length < 2) return null;
            contentType = parts[0].split(':')[1].split(';')[0];
            base64Data = parts[1];
        }

        const byteString = Utilities.base64Decode(base64Data);
        return Utilities.newBlob(byteString, contentType, "image");
    } catch(e) { 
        console.error("Error decoding base64: " + e.toString());
        return null; 
    }
}

function handleRegisterDevice(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Staff');
  if (!sheet) return { status: "error", message: "Staff sheet missing" };
  const data = sheet.getDataRange().getValues();
  const workerName = p['Worker Name'];
  const deviceId = p.deviceId;
  for (let i = 1; i < data.length; i++) {
    if (data[i][0] === workerName) {
      const existingId = (data[i][4] || '').toString().trim();
      // Only allow registration if column E is empty or already matches this device.
      // If a different device ID is bound, an admin must clear column E first.
      if (existingId && existingId !== deviceId) {
        console.warn(`Registration blocked for ${workerName}: bound to a different device.`);
        return { status: "device_denied", message: "This worker is already registered on another device. Ask your administrator to clear the existing registration." };   // __66_ (S155B-F5)
      }
      sheet.getRange(i + 1, 5).setValue(_cell_(deviceId));   // __58_ (S3-5)
      if (!existingId) _audit_('staff:registered', workerName, '', '', '', 'registerDevice', p.idempotencyKey,
                               'phone ' + _idTail_(deviceId) + ' registered (Staff col E was empty)');   // __59_
      return { status: "success", message: "Device successfully bound to " + workerName };
    }
  }
  return { status: "error", message: "Worker not found in Staff registry" };
}

function updateStaffStatus(p) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName('Staff');
    if(!sheet) return;
    const data = sheet.getDataRange().getValues();
    for(let i=1; i<data.length; i++) {
        if(data[i][0] === p['Worker Name']) {
            // Only update column E if it is empty or already matches this device.
            // Prevents visit events from overwriting a legitimately bound device ID.
            const existingId = (data[i][4] || '').toString().trim();
            const incomingId = (p['deviceId'] || '').toString().trim();
            let boundId = existingId;
            // __59_ (S112-2): an empty col E is filled by a post only when the worker had no open visit or alarm when the post
            // arrived (the gate's view, before this post). A phone set up offline still registers with its first visit start;
            // a stranger's post can no longer take the slot mid-visit after an administrator clears it.
            if (!existingId && incomingId && _GATE_CTX && _GATE_CTX.openBefore === false) {
                sheet.getRange(i+1, 5).setValue(_cell_(incomingId));   // __58_ (S3-5)
                boundId = incomingId;
                _audit_('staff:device-bound', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey,
                        'Staff col E was empty and no visit was open - phone ' + _idTail_(incomingId) + ' is now the registered phone');
            } else if (!existingId && incomingId) {
                _audit_('staff:device-not-bound', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey,
                        'Staff col E is empty but ' + (_GATE_CTX ? 'a visit or alarm was open' : 'the gate did not run') +
                        ' - phone ' + _idTail_(incomingId) + ' not registered by this post (registration, or a post with no visit open, does it)');
            }
            if(p['Template Name'] && p['Template Name'].includes('Vehicle')) {
                sheet.getRange(i+1, 6).setValue(new Date()); 
                try {
                    const rData = JSON.parse(p['Visit Report Data']);
                    const term = CONFIG.VEHICLE_TERM || "WOF";
                    const expKey = Object.keys(rData).find(k => k.includes('Expiry') || k.includes(term) || k.includes('Rego'));
                    if(expKey && rData[expKey]) { sheet.getRange(i+1, 7).setValue(_cell_(rData[expKey])); }
                } catch(e){}
            }
            // Persist ntfy topics to Staff sheet columns H (8) and I (9) so that
            // server-triggered escalations can push notifications without needing
            // the topics in the Visits row. Only written when present — never blanked.
            const emgNtfy = (p['Emergency Contact Ntfy'] || '').toString().trim();
            const escNtfy = (p['Escalation Contact Ntfy'] || '').toString().trim();
            // __59_ (S115-F3): only the registered phone (or the master key) may change the contacts' push topics. Before, any
            // phone's post rewrote them, and the server's own overdue alerts then went to the stranger's topic.
            const _topicsOk = (!!boundId && incomingId === boundId) || String(p.key) === String(CONFIG.MASTER_KEY);
            if (_topicsOk) {
                const _adm = _stAdminSet_(data[0], data[i]);   // __66_ (S158B section C): an admin-set slot belongs to the sheet
                if (emgNtfy && !_adm.primary) sheet.getRange(i+1, 8).setValue(_cell_(emgNtfy));   // __58_ (S3-5)
                if (escNtfy && !_adm.escalation) sheet.getRange(i+1, 9).setValue(_cell_(escNtfy));
            } else if ((emgNtfy && emgNtfy !== String(data[i][7] == null ? '' : data[i][7]).trim()) ||
                       (escNtfy && escNtfy !== String(data[i][8] == null ? '' : data[i][8]).trim())) {
                _audit_('staff:topics-kept', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey,
                        'post from phone ' + _idTail_(incomingId) + ' (registered ' + _idTail_(boundId) + ') carried different contact topics - Staff H/I not changed');
            }
            break;
        }
    }
}

function _cleanPhone(num) {
    if (num === null || num === undefined || num === '') return null;
    // __46_ (R38): Sheets stores an unformatted phone cell as a NUMBER and drops its leading 0 (0226000000 is read
    // back as 226000000). The old code then just added '+', giving +226000000 (Burkina Faso). Rules, in order:
    //   written with + or 00            -> international as written
    //   starts with 0                   -> national: country code replaces the 0
    //   10+ digits starting with the country code digits -> international without its '+'
    //   up to 10 digits otherwise       -> national number that lost its 0 (country code added)
    //   anything longer                 -> '+' added
    const raw = num.toString().trim();
    let n = raw.replace(/[^0-9]/g, '');
    if (n.length < 5) return null;
    const cc = (String(CONFIG.COUNTRY_CODE || '').includes('%%') ? '' : String(CONFIG.COUNTRY_CODE || '')).replace(/[^0-9]/g, '') || '64';
    if (raw.charAt(0) === '+') return '+' + n;
    if (raw.indexOf('00') === 0) return '+' + n.substring(2);
    if (n.charAt(0) === '0') return '+' + cc + n.substring(1);
    if (n.length >= 10 && n.indexOf(cc) === 0) return '+' + n;
    if (n.length <= 10) return '+' + cc + n;
    return '+' + n;
}

/**
 * Formats a phone number for human-readable display in emails.
 * Applies the same country-code logic as _cleanPhone(), then adds spacing.
 * Examples: "226000000" → "+64 22 600 0000", "0211234567" → "+64 21 123 4567"
 */
function _formatPhoneDisplay(num) {
    if (!num) return 'Not provided';
    const cleaned = _cleanPhone(num.toString());
    if (!cleaned) return num.toString();
    // +64 XX XXX XXXX  (NZ 8-digit local e.g. mobiles)
    const m = cleaned.match(/^(\+\d{2})(\d{2})(\d{3})(\d{4})$/);
    if (m) return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
    // +64 X XXX XXXX  (NZ 7-digit local)
    const m2 = cleaned.match(/^(\+\d{2})(\d{1})(\d{3})(\d{4})$/);
    if (m2) return `${m2[1]} ${m2[2]} ${m2[3]} ${m2[4]}`;
    // Fallback — add a space after the country code at minimum
    return cleaned.replace(/^(\+\d{2})(\d+)$/, '$1 $2');
}

/**
 * Logs Textbelt SMS send results.
 * Always writes to Logger.log (every send, success or failure).
 * Appends a row to the 'SMS Log' sheet only on failure, so failures persist
 * across executions and can be reviewed without catching a live run.
 * Sheet is auto-created with headers on first use.
 */
function _logSmsResult_(to, body, parsed, isNetworkError) {
    const success   = !isNetworkError && parsed && parsed.success === true;
    const status    = isNetworkError  ? 'NETWORK_ERROR'
                    : success         ? 'OK'
                    : 'REJECTED';
    const errorMsg  = isNetworkError  ? (parsed || 'Unknown network error')
                    : (parsed && parsed.error) ? parsed.error
                    : (parsed && parsed.message) ? parsed.message
                    : '';
    const quotaLeft = (parsed && parsed.quotaRemaining !== undefined)
                    ? parsed.quotaRemaining : '';
    const textId    = (parsed && parsed.textId) ? parsed.textId : '';
    const preview   = (body || '').substring(0, 120);

    // Always log full detail to the execution transcript.
    Logger.log('[SMS] to=' + to + ' status=' + status +
               ' textId=' + textId + ' quota=' + quotaLeft + ' error="' + errorMsg +
               '" body="' + preview + '"');

    if (success) return;

    try {
        const ss    = SpreadsheetApp.getActiveSpreadsheet();
        let logSheet = ss.getSheetByName('SMS Log');
        if (!logSheet) {
            logSheet = ss.insertSheet('SMS Log');
            logSheet.appendRow([
                'Timestamp', 'To', 'Status', 'Quota Remaining', 'Text ID', 'Error', 'Message Preview'
            ]);
            logSheet.setFrozenRows(1);
        }
        logSheet.appendRow(_cellRow_([
            new Date(), to, status, quotaLeft, textId, errorMsg, preview
        ]));
    } catch (sheetErr) {
        Logger.log('[SMS] Could not write to SMS Log sheet: ' + sheetErr.toString());
    }
    // __69_ (S177-T2): counted in the daily health email (no number recorded - the last 3 digits only)
    _svcFail_('sms', '', status + (errorMsg ? ' - ' + String(errorMsg).substring(0, 80) : '') + ' (to ...' + String(to == null ? '' : to).replace(/\D/g, '').slice(-3) + ')');
}

/**
 * SMS Provider Dispatcher
 * Routes outbound SMS to the configured provider. All results are logged via
 * _logSmsResult_() — successes to Logger.log only; failures also written to the SMS Log sheet.
 * Safe to call even when no provider is configured — logs a skip and returns.
 */
function _sendSms_(to, body) {
    const provider = (CONFIG.SMS_PROVIDER || '').toLowerCase().trim();
    Logger.log('[SMS] Provider="' + provider + '" to=' + to);
    switch (provider) {
        case 'twilio':   _sendViaTwilio_(to, body);   break;
        case 'burst':    _sendViaBurst_(to, body);     break;
        case 'textbelt': _sendViaTextbelt_(to, body);  break;
        default:
            Logger.log('[SMS] No provider configured (SMS_PROVIDER="' + provider + '") — skipping send.');
    }
}

/** Twilio — NZ, UK, Canada */
function _sendViaTwilio_(to, body) {
    const sid = CONFIG.TWILIO_ACCOUNT_SID;
    const url = 'https://api.twilio.com/2010-04-01/Accounts/' + sid + '/Messages.json';
    try {
        const resp = UrlFetchApp.fetch(url, {
            method: 'post',
            headers: { Authorization: 'Basic ' + Utilities.base64Encode(sid + ':' + CONFIG.TWILIO_AUTH_TOKEN) },
            payload: { To: to, From: CONFIG.TWILIO_FROM, Body: body },
            muteHttpExceptions: true
        });
        let parsed = null;
        try { parsed = JSON.parse(resp.getContentText()); } catch(_) {}
        // Twilio success: response contains 'sid' and no 'error_code'.
        const ok = parsed && parsed.sid && !parsed.error_code;
        _logSmsResult_(to, body, {
            success:        ok,
            textId:         parsed && parsed.sid,
            error:          parsed && (parsed.message || parsed.error_message),
            quotaRemaining: ''
        }, false);
    } catch (e) { _logSmsResult_(to, body, e.toString(), true); }
}

/** Kudosity (formerly Burst SMS) — Australia / New Zealand */
function _sendViaBurst_(to, body) {
    try {
        const resp = UrlFetchApp.fetch('https://api.transmitsms.com/send-sms.json', {
            method: 'post',
            headers: {
                Authorization: 'Basic ' + Utilities.base64Encode(CONFIG.BURST_API_KEY + ':' + CONFIG.BURST_API_SECRET)
            },
            payload: { to: to, from: CONFIG.BURST_FROM, message: body },
            muteHttpExceptions: true
        });
        let parsed = null;
        try { parsed = JSON.parse(resp.getContentText()); } catch(_) {}
        // Kudosity (formerly Burst SMS) success: error.code === 0 (legacy) or 'SUCCESS' (current API)
        const ok = parsed && parsed.error && (parsed.error.code === 0 || parsed.error.code === 'SUCCESS');
        _logSmsResult_(to, body, {
            success:        ok,
            textId:         parsed && parsed.message_id,
            error:          parsed && parsed.error && parsed.error.description,
            quotaRemaining: ''
        }, false);
    } catch (e) { _logSmsResult_(to, body, e.toString(), true); }
}

/** Textbelt — US */
function _sendViaTextbelt_(to, body) {
    try {
        const resp = UrlFetchApp.fetch('https://textbelt.com/text', {
            method: 'post',
            payload: { phone: to, message: body, key: CONFIG.TEXTBELT_API_KEY },
            muteHttpExceptions: true
        });
        let parsed = null;
        try { parsed = JSON.parse(resp.getContentText()); } catch(_) {}
        _logSmsResult_(to, body, parsed, false);
    } catch (e) { _logSmsResult_(to, body, e.toString(), true); }
}

/**
 * RE-ENGINEERED: High-Urgency Alert Router
 * Fixes: GPS Variable injection and Dual-Contact SMS Routing.
 */
function triggerAlerts(p, type) {
    // __45_ (F89-1): a standard tier 1-3 alert is for the primary contact only. Blank every escalation channel here,
    // once, so no later step (email list, SMS list, the Staff-sheet ntfy lookup below) can add the escalation contact.
    const _primaryOnly = String((p && p['Contact Scope']) || '') === 'primary';
    if (_primaryOnly) p = Object.assign({}, p, { 'Escalation Contact Number': '', 'Escalation Contact Phone': '',
                                                 'Escalation Contact Email': '', 'Escalation Contact Ntfy': '' });

    // ── GPS HANDLING ────────────────────────────────────────────────────────
    // Guard: treat "0,0" as no fix (it's the worker app fallback when GPS
    // was unavailable, not a real coordinate).
    const rawGPS   = p['Last Known GPS'];
    const hasGPS   = rawGPS && rawGPS.trim() !== '' && rawGPS.trim() !== '0,0';
    // Parse lat/lng for w3w lookup and precise GPS validation.
    const gpsParts    = (rawGPS || '').trim().split(',');
    const gpsLat      = parseFloat(gpsParts[0]);
    const gpsLng      = parseFloat(gpsParts[1]);
    const hasValidGps = gpsParts.length === 2
        && !isNaN(gpsLat) && !isNaN(gpsLng)
        && Math.abs(gpsLat) > 0.001 && Math.abs(gpsLng) > 0.001
        && Math.abs(gpsLat) <= 90   && Math.abs(gpsLng) <= 180;
    // BUG FIX: previous code used $${} which injected a literal '$' into the URL.
    // Correct template literal interpolation is simply ${}.
    const gpsLink  = hasGPS
        ? `https://maps.google.com/?q=${encodeURIComponent(rawGPS.trim())}`
        : null;
    let   gpsText  = hasGPS   // __47_ (R51): let - the time or the site position is added below
        ? `<a href="${gpsLink}" style="color:#2563eb;">${_h_(rawGPS.trim())}</a>`
        : `Not available — please use the address above to locate ${_h_(_firstName_(p['Worker Name']) || 'the worker')}.`;
    // __43_ (Decision C): the SMS-only reverse geocode moved into the SMS step below. It used to run here, first,
    // delaying every alert (ntfy included) by a Nominatim round trip.

    // ── STATUS-SPECIFIC MESSAGING ──────────────────────────────────────────
    const status        = (p['Alarm Status'] || '').toUpperCase();
    const workerName    = p['Worker Name']    || 'The worker';
    const workerFirst   = _firstName_(p['Worker Name']) || 'the worker';   // __73_ (Request B): titles skipped; 'the worker' when none
    const _WhoC         = workerFirst === 'the worker' ? 'The worker' : workerFirst;   // __73_: at the start of a sentence
    const _duressLead   = _duressLead_(workerFirst);   // __73_ (S216-D2, S218-D2)
    // __47_ (R45, wording approved by Russell 22 Oct): for DURESS alerts (ntfy first line and an email step).
    const _duressCallLine = `If you call: the call may be overheard. Keep it calm and ordinary, and listen for any code phrase you have agreed with ${workerFirst}.`;
    const workerPhone    = _formatPhoneDisplay(p['Worker Phone Number']);
    // Clean tel: number (no spaces) for href — used in HTML email links only.
    // Plain text uses workerPhone; ntfy/SMS also use workerPhone (not the link).
    const workerPhoneTel  = _cleanPhone((p['Worker Phone Number'] || '').toString()) || '';
    const workerPhoneLink = workerPhoneTel
        ? `<a href="tel:${workerPhoneTel}" style="color:inherit;font-weight:bold;text-decoration:none;">${_h_(workerPhone)}</a>`
        : `<strong>${_h_(workerPhone)}</strong>`;
    const locationName  = p['Location Name']  || 'Unknown location';
    const locationAddr  = p['Location Address'] || '';
    // Format battery: stored as decimal (0.79) — display as percentage (79%)
    const _rawBattery   = p['Battery Level'];
    const _batteryNum   = parseFloat(_rawBattery);
    const battery       = isNaN(_batteryNum) ? (_rawBattery || 'Unknown')
                        : Math.round(_batteryNum <= 1 ? _batteryNum * 100 : _batteryNum) + '%';
    // Suppress internal alert strings that may have leaked into the Notes field
    const _rawNotes     = p['Notes'] || '';
    const notes         = /^Alert:|EMERGENCY|OVERDUE|ALARM|BREACH/i.test(_rawNotes) ? '' : _rawNotes;
    const visitNotes    = p['Visit Notes']    || '';
    // Detect critical timing mode from either status string or original visit Notes tag.
    // The [CRITICAL_TIMING] tag is injected by the worker PWA at visit start and preserved
    // in col L (Notes). visitNotes carries that original row value via triggerEscalation.
    const isCriticalTiming = status.includes('CRITICAL TIMING') || visitNotes.includes('[CRITICAL_TIMING]');
    // __60_ (S3-6): the HTML copies. Every value from the post is made safe ONCE here and the email uses these; the push, its
    // title, the SMS and the email subject use the plain values above (escaping there would show "&amp;").
    const _hWorkerName = _h_(workerName), _hWorkerFirst = _h_(workerFirst), _hLocationName = _h_(locationName),
          _hLocationAddr = _h_(locationAddr), _hNotes = _h_(notes), _hBattery = _h_(battery), _hStatus = _h_(status);
    const _hWho = _hWorkerFirst, _hWhoC = _h_(_WhoC), _hWhose = _h_(workerFirst + "'s"), _hWhoseC = _h_(_WhoC + "'s");   // __73_ (Request B)

    // Detect travel visit and extract start GPS from [START_GPS:...] tag in visit notes.
    // visitNotes contains the original TRAVELLING row Notes:
    // e.g. "Travel to Wellington Office started. Duration: 60m [CRITICAL_TIMING] [START_GPS:-36.84,174.76]"
    const isTravel       = visitNotes.includes('Travel to');
    const startGPSMatch  = visitNotes.match(/\[START_GPS:([^\]]+)\]/);
    const startGPS       = startGPSMatch ? startGPSMatch[1].trim() : null;
    const travelDestAddr = locationAddr ? ` (${_hLocationAddr})` : '';

    // Three-location block for travel overdue messages.
    // GPS strings are stored as "lat, lng" (with space) — strip for URL use.
    // __60_ (S3-6): a GPS value goes into a map link only when it is a real coordinate pair (it comes from the post / visit notes)
    const _gpsUrl = (gps) => { const g = gps ? String(gps).replace(/\s/g, '') : ''; return /^-?\d{1,3}(\.\d+)?,-?\d{1,3}(\.\d+)?$/.test(g) ? g : null; };
    const currentGPS      = (p['Last Known GPS'] || '').trim();
    // __47_ (R51, R46): when the last position was recorded (col P on a ladder alert), in am/pm with how long ago. Only a
    // Date or ISO text is trusted: a phone's locale text ("22/10/2026, 3:16:05 pm") could be read as the wrong time.
    const _gpsAt          = _gpsTime_(p['GPS Timestamp']);
    const _gpsAtText      = _gpsAt ? _seenText_(_gpsAt) : '';
    const currentGPSTs    = _gpsAtText || null;
    const _isGeneralTrip  = isTravel && /^general travel$/i.test(String(locationName).trim());
    const _r51Due         = _alertDue_(p['Anticipated Departure Time']);
    // __47_ (R51, option d): a named-site visit with no live fix shows the site's stored position (Sites col M), labelled
    // as the site's. Never on a trip (the destination is not where the worker is) and never on a TEST.
    const _siteFix        = (!isTravel && !hasValidGps && !status.includes('TEST_ALERT')) ? _siteCoords_(locationName) : null;
    const _siteMapUrl     = _siteFix ? 'https://maps.google.com/?q=' + _siteFix.lat + '%2C' + _siteFix.lng : '';
    if (hasGPS && _gpsAtText) gpsText += ` <span style="color:#6b7280;">(at ${_gpsAtText})</span>`;
    else if (!hasGPS && _siteFix) gpsText = `<a href="${_siteMapUrl}" style="color:#2563eb;">${_siteFix.lat}, ${_siteFix.lng}</a> - the site's recorded position, not a live position from ${_hWhose} phone.`;
    const startGPSClean   = startGPS   ? _gpsUrl(startGPS)   : null;
    const currentGPSClean = currentGPS ? _gpsUrl(currentGPS) : null;

    // Individual map links — use friendly labels rather than raw coordinates.
    const startMapLink   = startGPSClean
        ? `<a href="https://www.google.com/maps?q=${startGPSClean}" style="color:#93c5fd;">Departure point (map)</a>`
        : null;
    const currentMapLink = currentGPSClean && currentGPSClean !== '0,0'
        ? `<a href="https://www.google.com/maps?q=${currentGPSClean}" style="color:#93c5fd;">Last known position${currentGPSTs ? ` at ${currentGPSTs}` : ''} (map)</a>`
        : null;
    const destMapLink    = _isGeneralTrip ? '<strong>Not given (general travel)</strong>'   // __47_ (R51)
        : locationAddr
        ? `<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(locationAddr)}" style="color:#93c5fd;">${_hLocationName}${travelDestAddr} (map)</a>`
        : `<strong>${_hLocationName}</strong>`;

    // Combined multi-point Google Maps URL using the ?api=1 format, which reliably
    // renders labelled pins (A = departure, B = last known, C = destination).
    // Falls back gracefully when points are missing.
    const _threePointMapUrl = (() => {
        if (!startGPSClean) return null;
        const waypoint = (currentGPSClean && currentGPSClean !== '0,0') ? currentGPSClean : null;
        const dest     = (locationAddr && !_isGeneralTrip) ? encodeURIComponent(locationAddr)   // __47_: no 'Field Work' pin
                       : (waypoint ? waypoint : null);
        if (!dest) return null;
        let url = `https://www.google.com/maps/dir/?api=1&origin=${startGPSClean}&destination=${dest}`;
        // Only add waypoint if it's distinct from both origin and destination
        if (waypoint && waypoint !== startGPSClean && waypoint !== dest) {
            url += `&waypoints=${waypoint}`;
        }
        return url;
    })();
    // Label for the map button — reflects how many distinct points are included.
    const _mapBtnLabel = (() => {
        const hasCurrent = currentGPSClean && currentGPSClean !== '0,0';
        const hasDest    = !!(locationAddr) && !_isGeneralTrip;
        if (hasCurrent && hasDest) return '📍 View all three locations on Google Maps →';
        if (hasCurrent || hasDest) return '📍 View route on Google Maps →';
        return '📍 View on Google Maps →';
    })();

    // Three-location HTML block — inserted into travel overdue message bodies.
    // The combined map link uses A/B/C labelled pins: A = departure, B = last known, C = destination.
    const travelLocationBlock = isTravel ? `
        <table style="width:100%;border-collapse:collapse;margin:12px 0;font-size:13px;">
            <tr style="background:#1e293b;">
                <td style="padding:8px 10px;border:1px solid #334155;color:#94a3b8;font-weight:bold;width:38%;">Started at</td>
                <td style="padding:8px 10px;border:1px solid #334155;color:#e2e8f0;">${startMapLink || '<em style="color:#64748b;">Not recorded</em>'}</td>
            </tr>
            <tr style="background:#0f172a;">
                <td style="padding:8px 10px;border:1px solid #334155;color:#94a3b8;font-weight:bold;">Most recent location</td>
                <td style="padding:8px 10px;border:1px solid #334155;color:#e2e8f0;">${currentMapLink || '<em style="color:#64748b;">Not reported since the trip started</em>'}</td>
            </tr>
            <tr style="background:#1e293b;">
                <td style="padding:8px 10px;border:1px solid #334155;color:#94a3b8;font-weight:bold;">Intended destination</td>
                <td style="padding:8px 10px;border:1px solid #334155;color:#e2e8f0;">${destMapLink}</td>
            </tr>
            <tr style="background:#0f172a;">
                <td style="padding:8px 10px;border:1px solid #334155;color:#94a3b8;font-weight:bold;">Expected arrival</td>
                <td style="padding:8px 10px;border:1px solid #334155;color:#e2e8f0;">${_r51Due ? _clockText_(_r51Due) : '<em style="color:#64748b;">Not recorded</em>'}</td>
            </tr>
            ${_threePointMapUrl ? `<tr style="background:#0f172a;"><td colspan="2" style="padding:8px 10px;border:1px solid #334155;text-align:center;"><a href="${_threePointMapUrl}" style="color:#38bdf8;font-weight:bold;">${_mapBtnLabel}</a><div style="font-size:11px;color:#64748b;margin-top:4px;">A = Departure &nbsp;·&nbsp; B = Last known &nbsp;·&nbsp; C = Destination</div></td></tr>` : ''}
        </table>` : '';

    const sentAt        = _ampm_(Utilities.formatDate(
                              new Date(), CONFIG.TIMEZONE, "dd/MM/yyyy, h:mm:ss a"));   // __46_: am/pm (Russell)

    // __46_ (R36): how long overdue, counted from the DUE time (col U, or the phone's due time on a phone post), worked
    // out now - at send time - so a late or re-sent alert shows the true figure. Missed-check-in alerts only: never
    // PANIC/SOS/DURESS/TEST, and nothing before the due time (a Critical Timing welfare miss).
    const _isOverdueFamily = !/DURESS|PANIC|SOS|TEST_ALERT/.test(status) && /OVERDUE|EMERGENCY|CRITICAL TIMING/.test(status);
    // __72_ (S211-D2, Russell 5 Dec): an overdue alert for a visit row that holds a DURESS - no tap-to-call, no "Call worker"
    // button, and the R45 duress call line in the push and the email. Set by _escalationPayload_, handleWorkerPost, _busyPathAlert_.
    // __73_ (S215-D1, S216-D2): every alert for a row under DURESS (overdue, Critical Timing, welfare, re-sends, a PANIC posted on it).
    const _duressRow72 = !/DURESS|TEST_ALERT/.test(status) && String(p['Row Under Duress'] || '') === 'true';
    const _dueAt     = _alertDue_(p['Anticipated Departure Time']);
    const _nowMs     = new Date().getTime();
    const _overMin   = (_isOverdueFamily && _dueAt && _nowMs >= _dueAt.getTime()) ? Math.floor((_nowMs - _dueAt.getTime()) / 60000) : null;
    const _dueClock  = (_overMin !== null) ? _clockText_(_dueAt) : '';
    const _stdTier   = LADDER_STD_STATUSES.indexOf(status) + 1;   // 1-4 on the standard ladder, 0 otherwise
    const _firstAlertClock = (_overMin !== null && _stdTier > 1) ? _clockText_(new Date(_dueAt.getTime() + _graceMinutes_() * 60000)) : '';
    let   _dueSentence = (_overMin === null) ? '' :
        `<strong>${_hWorkerName} was due to ${isTravel ? 'arrive' : 'check out'} at ${_dueClock}` +
        (_overMin >= 1 ? ` and is now ${_overMin} minute${_overMin === 1 ? '' : 's'} overdue.` : ' and is now overdue.') + '</strong>';
    // __50_ (R03): a missed welfare check. The ladder runs from an effective due time worked out from the miss, so "was due
    // to check out at ... N minutes overdue" would be wrong: say which welfare check was not answered, and when.
    const _wfAt    = (_overMin !== null) ? _alertDue_(p['Welfare Missed At']) : null;
    const _wfMin   = _wfAt ? Math.max(0, Math.floor((_nowMs - _wfAt.getTime()) / 60000)) : null;
    const _wfClock = _wfAt ? _clockText_(_wfAt) : '';
    const _wfVisitDue = _wfAt ? _alertDue_(p['Visit Due']) : null;
    if (_wfAt) _dueSentence = `<strong>${_hWorkerName} did not answer a welfare check at ${_wfClock}` +
        (_wfMin >= 1 ? ` (${_wfMin} minute${_wfMin === 1 ? '' : 's'} ago).` : '.') + '</strong>' +
        (_wfVisitDue ? ` ${_hWhoseC} visit was due to end at ${_clockText_(_wfVisitDue)}.` : '');
    // __46_ (R37): steps for any contact - a manager, a friend or family - who may not know the site.
    const _plainSteps = isTravel
        ? `<li><strong>Call or text ${_hWorkerFirst} now</strong> on ${workerPhoneLink}</li>
            <li>If there is no answer, check whether ${_hWho} has arrived at <strong>${_hLocationName}</strong> - contact someone there, or anyone who may know where ${_hWho} is</li>
            <li>If you cannot reach ${_hWho} and are worried, <strong>call emergency services (${EMERGENCY_NUMBER})</strong> and give the departure point and destination below</li>`
        : `<li><strong>Call or text ${_hWorkerFirst} now</strong> on ${workerPhoneLink}</li>
            <li>If there is no answer, try anyone who may know where ${_hWho} is - the site, the person ${_hWho} was visiting, or ${_hWhose} workplace</li>
            <li>If you cannot reach ${_hWho} and are worried, <strong>call emergency services (${EMERGENCY_NUMBER})</strong> and give the location below</li>`;

    // Colour, urgency label and action guidance are tailored to each status.
    let   headerColour  = '#dc2626';  // red  — default for alarms
    let   statusLabel   = status;
    let   whatHappened  = '';
    let   actionSteps   = '';
    let   noteToContact = '';
    let   ntfyPriority  = 'high';     // ntfy push priority for this alert type
    let   ntfyTags      = 'rotating_light';  // ntfy emoji tags

    if (status.includes('DURESS')) {
        headerColour  = '#7c3aed';  // purple — covert threat
        statusLabel   = 'DURESS — SILENT ALARM';
        ntfyPriority  = 'urgent';
        ntfyTags      = 'rotating_light,purple_circle';
        whatHappened  = `${_hWhoC} has activated a <strong>DURESS signal</strong>. This may mean ${_hWho} is under threat and unable to speak freely. <strong>Please treat this as a real emergency.</strong>`;
        actionSteps   = `
            <li>Try to <strong>call or text ${_hWorkerFirst}</strong> on ${workerPhoneLink}</li>
            <li><strong>${_h_(_duressCallLine)}</strong></li>
            <li>If there is no answer within a few minutes, contact someone at the site and ask that person to check on ${_hWhose} safety</li>
            <li>If you believe ${_hWho} is in danger, <strong>contact emergency services (${EMERGENCY_NUMBER})</strong></li>
            <li>Once contact is made, ask ${_hWho} to resolve the alert using ${_hWhose} safety app or call ${_hWhose} Safety Manager</li>`;
        noteToContact = `Before escalating to police, consider that ${_hWho} may be unable to speak freely. A silent duress is designed to look like a normal message — do not reveal that you have received this alert if you speak to someone at the scene who could be the threat.`;
    }
    else if (status.includes('PANIC') || status.includes('SOS')) {
        headerColour  = '#dc2626';
        statusLabel   = 'PANIC / SOS — MANUAL ALARM';
        ntfyPriority  = 'urgent';
        ntfyTags      = 'rotating_light,red_circle';
        whatHappened  = `${_hWhoC} has <strong>manually triggered a SOS panic alarm</strong>. ${_hWhoC} may be in immediate danger.`;
        actionSteps   = `
            <li>Try to <strong>call ${_hWorkerFirst}</strong> on ${workerPhoneLink} immediately</li>
            <li>If there is no answer, contact someone at the site to check on ${_hWho}</li>
            <li>If you believe ${_hWho} is in danger, <strong>contact emergency services (${EMERGENCY_NUMBER})</strong></li>
            <li>Once contact is made, ask ${_hWho} to clear the alarm using ${_hWhose} app PIN</li>`;
        noteToContact = `This alarm was triggered manually by ${_hWho} pressing the SOS button. It should be treated as a genuine alert unless confirmed otherwise.`;
    }
    else if (status.includes('CRITICAL TIMING') || (status.includes('EMERGENCY') && isCriticalTiming)) {
        headerColour  = '#dc2626';
        statusLabel   = isTravel ? 'EMERGENCY — OVERDUE TRAVEL (CRITICAL TIMING)' : 'EMERGENCY — CRITICAL TIMING BREACH';
        ntfyPriority  = 'urgent';
        ntfyTags      = 'rotating_light,red_circle';
        whatHappened  = isTravel
            ? `${_hWhoC} was <strong>travelling to ${_hLocationName}${travelDestAddr}</strong> and <strong>has not arrived at the scheduled time</strong>. ${_hWhoC} had activated Critical Timing Mode before departing — this bypasses the normal grace period and triggers an immediate alert. <strong>Please treat this as a genuine emergency.</strong>`
            : `${_hWhoC} <strong>did not check out at the scheduled time and had activated Critical Timing Mode</strong> before ${_hWhose} visit. Critical Timing Mode is used when a worker has specific concern about the importance of timely contact — it bypasses the normal grace period and triggers an immediate alert. <strong>Please treat this as a genuine emergency.</strong>`;
        actionSteps   = isTravel
            ? `<li>Try to <strong>call ${_hWorkerFirst}</strong> on ${workerPhoneLink} immediately</li>
            <li>If there is no answer, check whether ${_hWho} has arrived at <strong>${_hLocationName}</strong> — contact someone there if possible</li>
            <li>If unreachable, <strong>contact emergency services (${EMERGENCY_NUMBER})</strong> and provide the departure point and intended destination above</li>`
            : `<li>Try to <strong>call ${_hWorkerFirst}</strong> on ${workerPhoneLink} immediately</li>
            <li>If there is no answer, contact someone at the site to check on ${_hWhose} welfare</li>
            <li>If unreachable, <strong>contact emergency services (${EMERGENCY_NUMBER})</strong> and provide the location above</li>`;
        noteToContact = isTravel
            ? `This alert was triggered immediately at ${_hWhose} scheduled arrival time because ${_hWho} had activated Critical Timing Mode before departing. Treat it with the same urgency as a manual panic alarm.`
            : `This alert was triggered immediately at ${_hWhose} scheduled check-out time because ${_hWho} had activated Critical Timing Mode — indicating ${_hWho} had a specific concern about timing. Treat it with the same urgency as a manual panic alarm.`;

        // Critical Timing repeat alerts (sent by checkOverdueVisits at due + 5 and due + 10).
        // statusLabel feeds the email subject, SMS and ntfy title, so it must carry the message alone.
        if (status.includes('CRITICAL TIMING FINAL NOTICE')) {
            statusLabel  = 'FINAL NOTICE — SAFETY STILL UNRESOLVED (CRITICAL TIMING) — NO FURTHER ALERTS';
            whatHappened = `<strong>FINAL NOTICE — ${_hWorkerName} is still unaccounted for.</strong> This is the third and final automatic alert. ${_hWhoseC} safety has not been confirmed. <strong>No further alerts will be sent — please act now.</strong><br><br>` + whatHappened;
        } else if (status.includes('CRITICAL TIMING REPEAT')) {
            statusLabel  = 'SECOND ALERT — ' + statusLabel;
            whatHappened = `<strong>SECOND ALERT — there has still been no contact from ${_hWorkerName}.</strong> One final notice will follow if ${_hWhose} safety is not confirmed.<br><br>` + whatHappened;
        }
        if (_dueSentence) whatHappened = _dueSentence + '<br><br>' + whatHappened;   // __46_ (R36)
    }
    else if (status.includes('EMERGENCY')) {
        headerColour  = '#dc2626';
        statusLabel   = isTravel ? 'EMERGENCY — OVERDUE TRAVEL' : 'EMERGENCY — SIGNIFICANTLY OVERDUE';
        ntfyPriority  = 'urgent';
        ntfyTags      = 'rotating_light,red_circle';
        whatHappened  = isTravel
            ? `${_hWhoC} was <strong>travelling to ${_hLocationName}${travelDestAddr}</strong> and is <strong>significantly overdue</strong>. We have not been able to confirm ${_hWhose} safety.`
            : `This worker is <strong>significantly overdue</strong> and we have not been able to confirm ${_hWhose} safety. ${_hWhoseC} grace period has expired.`;
        if (_dueSentence) {   // __46_ (R36/R37)
            whatHappened = _dueSentence + (isTravel ? ` ${_hWhoC} was travelling to <strong>${_hLocationName}${travelDestAddr}</strong>.` : '') +
                ' We have not been able to confirm ' + _hWhose + ' safety.' +
                (_stdTier === 4 ? `<br><br>The main contact was first alerted at ${_firstAlertClock}. All contacts have now been alerted. <strong>This is the final automatic alert.</strong>` : '');
        }
        actionSteps   = isTravel
            ? `<li>Try to <strong>call ${_hWorkerFirst}</strong> on ${workerPhoneLink} immediately</li>
            <li>Check whether ${_hWho} has arrived at <strong>${_hLocationName}</strong> — contact someone there if possible</li>
            <li>If unreachable after a reasonable effort, <strong>consider contacting emergency services (${EMERGENCY_NUMBER})</strong> and providing the departure point and intended destination above</li>`
            : `<li>Try to <strong>call ${_hWorkerFirst}</strong> on ${workerPhoneLink} immediately</li>
            <li>Contact someone at the site to check on ${_hWhose} welfare</li>
            <li>If unreachable after a reasonable effort, <strong>consider contacting emergency services (${EMERGENCY_NUMBER})</strong> and providing the location above</li>`;
        actionSteps   = _plainSteps;   // __46_ (R37)
        noteToContact = isTravel
            ? `Before escalating to police, consider that ${_hWho} may still be en route, out of coverage, or have a flat battery. Try calling, texting, and checking with the destination first.`
            : `Before escalating to police, consider that ${_hWho} may be out of mobile data coverage, may have closed the app, or may have a flat battery. Try calling, texting, and checking with the site first.`;
    }
    else if (status.includes('OVERDUE') || status.includes('CRITICAL ESCALATION') || status.includes('OVERDUE WARNING')) {
        headerColour  = isCriticalTiming ? '#dc2626' : '#d97706';  // red if critical timing, amber otherwise
        statusLabel   = isTravel
            ? (isCriticalTiming ? 'OVERDUE TRAVEL — CRITICAL TIMING MODE ACTIVE' : 'OVERDUE TRAVEL — NOT YET ARRIVED')
            : (isCriticalTiming ? 'OVERDUE — CRITICAL TIMING MODE ACTIVE' : 'OVERDUE — MISSED CHECK-IN');
        ntfyPriority  = 'urgent';   // __46_ (R01, session 73 decision): every overdue alert is urgent, not only Critical Timing
        ntfyTags      = isCriticalTiming ? 'rotating_light,red_circle' : 'warning,yellow_circle';
        whatHappened  = isTravel
            ? (isCriticalTiming
                ? `${_hWhoC} was <strong>travelling to ${_hLocationName}${travelDestAddr}</strong> and <strong>has not arrived as scheduled</strong>. ${_hWhoC} had activated Critical Timing Mode before departing. <strong>Please act on this promptly.</strong>`
                : `${_hWhoC} was <strong>travelling to ${_hLocationName}${travelDestAddr}</strong> and <strong>has not arrived as scheduled</strong>. ${_hWhoC} may be delayed, unreachable, or in difficulty.`)
            : (isCriticalTiming
                ? `${_hWhoC} <strong>has not checked out as scheduled and had activated Critical Timing Mode</strong> before ${_hWhose} visit. Critical Timing Mode is used when a worker has specific concern about the importance of timely contact. <strong>Please act on this promptly.</strong>`
                : `${_hWhoC} <strong>has not checked out as scheduled</strong>. ${_hWhoC} may be delayed, unreachable, or in difficulty.`);
        if (_dueSentence) {   // __46_ (R36/R37)
            whatHappened = isCriticalTiming
                ? _dueSentence + '<br><br>' + whatHappened
                : _dueSentence + (isTravel ? ` ${_hWhoC} was travelling to <strong>${_hLocationName}${travelDestAddr}</strong> and may be delayed, unreachable, or in difficulty.`
                                           : ' ' + _hWhoC + ' may be delayed, unreachable, or in difficulty.');
            if (_stdTier === 2 || _stdTier === 3) whatHappened += `<br><br>You were first alerted at ${_firstAlertClock}. <strong>There has still been no contact.</strong>`;
        }
        actionSteps   = isTravel
            ? `<li>Try to <strong>call or text ${_hWorkerFirst}</strong> on ${workerPhoneLink}</li>
            <li>Check whether ${_hWho} has arrived at <strong>${_hLocationName}</strong> — contact someone there if possible</li>
            <li>If ${_hWho} remains unreachable and you have concerns, <strong>contact emergency services (${EMERGENCY_NUMBER})</strong></li>`
            : `<li>Try to <strong>call or text ${_hWorkerFirst}</strong> on ${workerPhoneLink}</li>
            <li>If you cannot reach ${_hWho}, contact someone at the site and ask that person to check on ${_hWhose} safety</li>
            <li>If ${_hWho} remains unreachable and you have concerns, <strong>contact emergency services (${EMERGENCY_NUMBER})</strong></li>`;
        if (!isCriticalTiming) actionSteps = _plainSteps;   // __46_ (R37)
        noteToContact = isTravel
            ? (isCriticalTiming
                ? `${_hWhoC} had activated Critical Timing Mode before departing, indicating a specific concern about timing. Treat this alert with higher urgency than a standard overdue travel notification.`
                : `Before escalating to police, consider that ${_hWho} may be running late, out of coverage, or have a flat battery. Try calling, texting, and checking with the destination first.`)
            : (isCriticalTiming
                ? `${_hWhoC} had activated Critical Timing Mode before ${_hWhose} visit, indicating a specific concern about timing. Treat this alert with higher urgency than a standard missed check-in.`
                : `Before escalating to police, consider that ${_hWho} may be running late, out of coverage, or have a flat battery. Try calling, texting, and other contact methods first.`);
    }
    else if (status.includes('TEST_ALERT')) {
        headerColour  = '#1d4ed8';  // blue — not a real emergency
        statusLabel   = 'TEST — Safety System Check';
        ntfyPriority  = 'default';
        ntfyTags      = 'test_tube,blue_circle';
        whatHappened  = `This is a <strong>scheduled test</strong> of ${_hWorkerName}'s lone worker safety app. <strong>No action is required.</strong>`;
        actionSteps   = `
            <li>No action required — this confirms your emergency contact details are correct and alerts are reaching your inbox</li>
            <li>Please check that this email did not land in your spam folder</li>
            <li>If you did <em>not</em> expect this test, contact ${_hWorkerName} on ${workerPhoneLink} to confirm it was sent intentionally</li>`;
        noteToContact = '';
    }
    else {
        // Fallback for any other status (CRITICAL TIMING, LOW BATTERY, etc.)
        whatHappened  = `A safety event has been recorded for ${_hWho}. Status: <strong>${_hStatus}</strong>.`;
        actionSteps   = `<li>Try to contact <strong>${_hWorkerFirst}</strong> on ${workerPhoneLink}</li>
                         <li>If you have concerns about ${_hWhose} safety, contact emergency services (${EMERGENCY_NUMBER})</li>`;
        noteToContact = '';
    }

    // __63_ (BE1): the repeat (+5) and final notice (+10) of an alarm raised with no visit running. statusLabel feeds the push
    // title, the email subject and the SMS, so it carries the message alone.
    const _idleRep = (status.includes('DURESS') || status.includes('PANIC') || status.includes('SOS'))
        ? (status.includes('FINAL NOTICE') ? 3 : status.includes('REPEAT') ? 2 : 0) : 0;
    const _idleAt = _idleRep ? _alertDue_(p['Alarm Raised At']) : null;
    const _idleClock = _idleAt ? _clockText_(_idleAt) : '';
    const _idleDuress = _idleRep > 0 && status.includes('DURESS');   // __73_ (S216-D2): a DURESS repeat says DURESS first
    if (_idleRep === 3) {
        statusLabel  = (_idleDuress ? 'DURESS - FINAL NOTICE - SILENT ALARM' : 'FINAL NOTICE - ' + statusLabel) + ' - STILL NOT CLEARED - NO FURTHER ALERTS';
        whatHappened = `<strong>FINAL NOTICE - the alarm ${_hWorkerName} raised${_idleClock ? ' at ' + _h_(_idleClock) : ''} has still not been cleared.</strong> This is the third and final automatic alert. <strong>No further alerts will be sent - please act now.</strong><br><br>` + whatHappened;
    } else if (_idleRep === 2) {
        statusLabel  = (_idleDuress ? 'DURESS - SECOND ALERT - SILENT ALARM' : 'SECOND ALERT - ' + statusLabel) + ' - STILL NOT CLEARED';
        whatHappened = `<strong>SECOND ALERT - the alarm ${_hWorkerName} raised${_idleClock ? ' at ' + _h_(_idleClock) : ''} has not been cleared.</strong> One final notice will follow in 5 minutes if it is still not cleared.<br><br>` + whatHappened;
    }

    // __50_ (R03): welfare wording replaces the "did not check out" text of the ladder steps.
    if (_wfAt) {
        const _wfFinal = status.includes('CRITICAL TIMING FINAL NOTICE'), _wfRepeat = status.includes('CRITICAL TIMING REPEAT');
        if (isCriticalTiming) {
            statusLabel  = (_wfFinal ? 'FINAL NOTICE - ' : _wfRepeat ? 'SECOND ALERT - ' : '') + 'WELFARE CHECK NOT ANSWERED (CRITICAL TIMING)';
            whatHappened = _dueSentence + '<br><br>' +
                (_wfFinal ? `<strong>FINAL NOTICE - ${_hWorkerName} is still unaccounted for.</strong> This is the third and final automatic alert. <strong>No further alerts will be sent - please act now.</strong><br><br>`
                 : _wfRepeat ? `<strong>SECOND ALERT - there has still been no contact from ${_hWorkerName}.</strong> One final notice will follow if ${_hWhose} safety is not confirmed.<br><br>` : '') +
                `${_hWorkerName} had activated Critical Timing Mode for this visit, so timely contact matters. <strong>Please treat this as a genuine emergency.</strong>`;
            noteToContact = `The safety app asked ${_hWorkerFirst} "Are you OK?" at ${_wfClock} and there was no answer. Critical Timing Mode was on, so treat this with the same urgency as a manual panic alarm.`;
        } else {
            statusLabel  = (_stdTier === 4 ? 'EMERGENCY - ' : '') + 'WELFARE CHECK NOT ANSWERED';
            whatHappened = _dueSentence + ' ' + _hWhoC + ' may be unwell, unable to reach ' + _hWhose + ' phone, or in difficulty.' +
                ((_stdTier === 2 || _stdTier === 3) ? `<br><br>You were first alerted at ${_firstAlertClock}. <strong>There has still been no contact.</strong>` : '') +
                (_stdTier === 4 ? `<br><br>The main contact was first alerted at ${_firstAlertClock}. All contacts have now been alerted. <strong>This is the final automatic alert.</strong>` : '');
            noteToContact = `The safety app asked ${_hWorkerFirst} "Are you OK?" at ${_wfClock} and there was no answer. Before calling emergency services, consider that the phone may be out of reach, out of coverage or flat - try calling, texting and the site first.`;
        }
    }
    if (_duressRow72) actionSteps = `<li><strong>${_h_(_duressCallLine)}</strong></li>` + actionSteps;   // __72_ (S211-D2)
    const _duressFollow = _duressRow72 || _idleDuress;   // __73_ (S216-D2): an alert that follows a DURESS
    if (_duressFollow) whatHappened = `<strong>${_h_(_duressLead)}</strong><br><br>` + whatHappened;
    if (_duressRow72) statusLabel = 'DURESS - ' + statusLabel;   // __73_ (S216-D2): email header and Status line (and the title below)
    const headerEmoji = status.includes('TEST_ALERT') ? '🧪' : '🚨';

    // __46_ (R36, Decision 3): plain hyphens in every label; on an overdue alert the overdue time leads the ntfy title,
    // the email subject and the SMS. The email header and Status line keep the descriptive label.
    statusLabel = statusLabel.replace(/\s*—\s*/g, ' - ');
    let _titleLabel = statusLabel;
    if (_overMin !== null) {
        if (isCriticalTiming && status.includes('CRITICAL TIMING FINAL NOTICE'))  _titleLabel = `FINAL NOTICE - CRITICAL TIMING - ${_overMin} MIN OVERDUE`;
        else if (isCriticalTiming && status.includes('CRITICAL TIMING REPEAT'))   _titleLabel = `SECOND ALERT - CRITICAL TIMING - ${_overMin} MIN OVERDUE`;
        else if (isCriticalTiming) _titleLabel = `CRITICAL TIMING - ${_overMin >= 1 ? _overMin + ' MIN OVERDUE' : 'OVERDUE NOW'} (due ${_dueClock})`;
        else if (status.includes('EMERGENCY')) _titleLabel = `EMERGENCY - ${_overMin} MIN OVERDUE`;
        else _titleLabel = `OVERDUE ${_overMin} MIN`;
    }
    if (_wfAt) _titleLabel = isCriticalTiming   // __50_ (R03)
        ? (status.includes('CRITICAL TIMING FINAL NOTICE') ? 'FINAL NOTICE - CRITICAL TIMING - WELFARE CHECK NOT ANSWERED'
           : status.includes('CRITICAL TIMING REPEAT') ? 'SECOND ALERT - CRITICAL TIMING - WELFARE CHECK NOT ANSWERED'
           : `CRITICAL TIMING - WELFARE CHECK NOT ANSWERED (${_wfClock})`)
        : (_stdTier === 4 ? `EMERGENCY - WELFARE CHECK NOT ANSWERED (${_wfClock})` : `WELFARE CHECK NOT ANSWERED (${_wfClock})`);
    if (_duressRow72 && _titleLabel.indexOf('DURESS') !== 0) _titleLabel = 'DURESS - ' + _titleLabel;   // __73_ (S216-D2): title, subject, SMS
    const _alertTitle = `${headerEmoji} ${_titleLabel} - ${workerName}`;
    const _smsLabel   = _titleLabel + ((_overMin !== null && !_wfAt && _titleLabel.indexOf('(due ') < 0) ? ` (due ${_dueClock})` : '');

    // __46_ (R40): tap the notification to call the worker; "Call worker" and (with a GPS fix) "Map" buttons.
    // The proxy must forward Click and Actions (proxy_ntfy__2_.php); an older proxy drops them and the alert still goes.
    // Labels: no commas or semicolons (Actions separators); the map comma is sent as %2C. No Click on a TEST alert.
    const _ntfyExtra = {};
    // __47_ (R45): no tap-to-call on DURESS - a stray tap must not ring the worker's phone in front of a threat.
    if (workerPhoneTel && !status.includes('TEST_ALERT') && !status.includes('DURESS') && !_duressRow72) _ntfyExtra.click = 'tel:' + workerPhoneTel;   // __72_
    const _ntfyActs = [];   // __73_ (S215-D1): no "Call worker" button on any duress alert
    if (workerPhoneTel && !_duressRow72 && !status.includes('DURESS')) _ntfyActs.push('view, ' + _ntfyLabel_('📞 Call worker', 'Call worker') + ', tel:' + workerPhoneTel);
    if (hasValidGps) _ntfyActs.push('view, ' + _ntfyLabel_('📍 Map', 'Map') + ', https://maps.google.com/?q=' + gpsLat + '%2C' + gpsLng);
    else if (_siteFix) _ntfyActs.push('view, ' + _ntfyLabel_('📍 Site map', 'Site map') + ', ' + _siteMapUrl);   // __47_ (R51)
    if (_ntfyActs.length) _ntfyExtra.actions = _ntfyActs.join('; ');

    // __43_ (Decision C): ntfy FIRST. It is the instant, audible channel; email (about 4 s per contact) and SMS follow.
    // ── NTFY PUSH ROUTING ─────────────────────────────────────────────────
    // Sends an instant push notification to each contact's phone via the ntfy app.
    // Fires in addition to email and SMS — never instead of them. __43_: sent before them.
    // Silently skipped per-contact if no ntfy topic is configured.
    // __47_ (R51): the position line - live fix with its time, else (site) the site's stored position, else (trip) not reported.
    const _ntfyGpsLine = hasGPS
        ? (isTravel ? `Last known position${_gpsAtText ? ' at ' + _gpsAtText : ''}: ${gpsLink}` : `GPS${_gpsAtText ? ' (at ' + _gpsAtText + ')' : ''}: ${gpsLink}`)
        : (isTravel ? 'Last known position: not reported since the trip started'
                    : (_siteFix ? `Site location (the site's recorded position, not a live one): ${_siteMapUrl}` : 'GPS: Not available'));
    // __60_ (R78, Russell 5 Nov): the 3 words of the live fix, through the proxy (it gives up after 3 s); one message either way
    const _w3wPush = hasValidGps ? _w3wForPush_(gpsLat, gpsLng, workerName) : null;
    const ntfyMessage = [
        _duressFollow ? _duressLead : '',   // __73_ (S216-D2, S218-D2)
        (status.includes('DURESS') || _duressRow72) ? _duressCallLine : '',   // __47_ (R45); __72_ (S211-D2)
        _idleRep === 3 ? `Final notice: the alarm raised${_idleClock ? ' at ' + _idleClock : ''} is still not cleared. No further alerts will be sent.` :   // __63_ (BE1)
        _idleRep === 2 ? `Second alert: the alarm raised${_idleClock ? ' at ' + _idleClock : ''} is still not cleared.` : '',
        _wfAt ? `Did not answer a welfare check at ${_wfClock}${_wfMin >= 1 ? ' (' + _wfMin + ' min ago)' : ''}.${_duressRow72 ? '' : ' Call ' + workerFirst + ' now.'}` :   // __50_ (R03); __73_ (S214R-N5)
        (_overMin !== null) ? `${isTravel ? 'Expected to arrive' : 'Was due'} ${_dueClock} - ${_overMin >= 1 ? 'now ' + _overMin + ' min overdue' : 'overdue now'}.${_duressRow72 ? '' : ' Call ' + workerFirst + ' now.'}` : '',   // __46_ (R36); __47_ (R51) trips; __73_ (S214R-N5)
        (_overMin !== null && _stdTier === 4) ? 'This is the final automatic alert.' : '',
        `Worker: ${workerName} · ${workerPhone}`,
        isTravel ? `Heading to: ${_isGeneralTrip ? 'not given (general travel)' : locationName + (locationAddr ? ' (' + locationAddr + ')' : '')}` : `Site: ${locationName}`,   // __47_ (R51)
        (!isTravel && locationAddr) ? `Address: ${locationAddr}` : '',
        _ntfyGpsLine,
        (_w3wPush && _w3wPush.words) ? `what3words: ///${_w3wPush.words}` : '',   // __60_ (R78)
        `Battery: ${battery}`,
        `Sent: ${sentAt}`
    ].filter(Boolean).join('\n');

    // Start with payload values (sent by the worker app from state.worker).
    // Fall back to Staff sheet (col H/I) — the authoritative source — in case the
    // worker's device has stale or empty ntfy config. Matches the All Clear pattern.
    let _alertEmgNtfy = (p['Emergency Contact Ntfy']  || '').toString().trim();
    let _alertEscNtfy = (p['Escalation Contact Ntfy'] || '').toString().trim();
    try {
        const _ss2 = SpreadsheetApp.getActiveSpreadsheet();
        const _staffSheet2 = _ss2.getSheetByName('Staff');
        if (_staffSheet2) {
            const _staffData2 = _staffSheet2.getDataRange().getValues();
            const _wName2 = (p['Worker Name'] || '').toString().trim();
            for (let _j2 = 1; _j2 < _staffData2.length; _j2++) {
                if ((_staffData2[_j2][0] || '').toString().trim() === _wName2) {
                    const _sEmg2 = (_staffData2[_j2][7] || '').toString().trim(); // col H
                    const _sEsc2 = (_staffData2[_j2][8] || '').toString().trim(); // col I
                    if (_sEmg2) _alertEmgNtfy = _sEmg2;
                    if (_sEsc2 && !_primaryOnly) _alertEscNtfy = _sEsc2;   // __45_ (F89-1)
                    break;
                }
            }
        }
    } catch (_e2) { console.warn('Alert ntfy Staff lookup failed: ' + _e2.toString()); }

    const ntfyContacts = [
        { topic: _alertEmgNtfy,  name: p['Emergency Contact Name']  },
        { topic: _alertEscNtfy,  name: p['Escalation Contact Name'] }
    ].filter(c => c.topic && c.topic.trim());

    const _pushFails = [];   // __69_ (S177-Q1, S177-T2): failed contact pushes, recorded after this alert's last send
    ntfyContacts.forEach(c => {
        const _pr = _sendNtfy(c.topic, _alertTitle, ntfyMessage, ntfyPriority, ntfyTags, _ntfyExtra);   // __46_ (R36, R40)
        if (!_pr || !_pr.ok) _pushFails.push({ who: c.topic === _alertEmgNtfy ? 'primary' : 'escalation', r: _pr });
    });

    // ── BUILD HTML EMAIL ───────────────────────────────────────────────────
    // what3words — optional. Only looked up when a valid GPS fix exists.
    const w3wAddress = (hasValidGps && CONFIG.W3W_API_KEY && !CONFIG.W3W_API_KEY.includes('%%'))
        ? _w3wForEmail_(gpsLat, gpsLng, _w3wPush)   // __60_ (R78): reuses the push lookup / 6-hour memory
        : null;

    const locationBlock = [
        `<tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap;vertical-align:top">Site:</td><td style="padding:4px 0"><strong>${_hLocationName}</strong></td></tr>`,
        locationAddr ? `<tr><td style="color:#6b7280;padding:4px 12px 4px 0;vertical-align:top">Address:</td><td style="padding:4px 0">${_hLocationAddr}</td></tr>` : '',
        `<tr><td style="color:#6b7280;padding:4px 12px 4px 0;vertical-align:top">GPS:</td><td style="padding:4px 0">${gpsText}</td></tr>`,
        w3wAddress ? `<tr><td style="color:#6b7280;padding:4px 12px 4px 0;vertical-align:top">what3words:</td><td style="padding:4px 0"><a href="https://what3words.com/${_h_(w3wAddress.replace('///', ''))}" style="color:#2563eb;">${_h_(w3wAddress)}</a></td></tr>` : ''
    ].filter(Boolean).join('');

    // Build a per-recipient email with the correct salutation.
    // Each recipient gets "Dear [their first name]" rather than a generic greeting.
    // ntfyTopic: if provided, a subscribe deeplink is shown in TEST emails so contacts can opt in to push.
    const buildHtml = (recipientName, ntfyTopic) => {
        const salutation = recipientName
            ? `Dear ${_h_(recipientName.split(' ')[0])},`
            : 'Dear Emergency Contact,';
        const ntfyServer = (CONFIG.NTFY_SERVER && !CONFIG.NTFY_SERVER.includes('%%'))
            ? CONFIG.NTFY_SERVER.replace(/\/$/, '')
            : 'https://ntfy.sh';
        // Always shown in TEST_ALERT emails — this is the onboarding moment.
        // Two states: topic already configured (show subscribe button) or not yet set up (show instructions).
        const ntfySubscribeBlock = status.includes('TEST_ALERT')
            ? (ntfyTopic && ntfyTopic.trim()
                ? `<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:16px 20px;margin:24px 0 0">
                     <p style="margin:0 0 8px;font-size:13px;font-weight:bold;color:#1e40af">📲 Enable Instant Push Notifications</p>
                     <p style="margin:0 0 12px;font-size:13px;color:#374151">Install the free <strong>ntfy app</strong> on your phone and tap the button below to subscribe to <strong>${_hWorkerName}'s</strong> safety alerts. You'll receive a push notification the instant an alarm fires — no need to check your email.</p>
                     <a href="${ntfyServer}/${_h_(encodeURIComponent(ntfyTopic.trim()))}" style="display:inline-block;background:#1d4ed8;color:#fff;font-size:13px;font-weight:bold;padding:10px 20px;border-radius:6px;text-decoration:none">Subscribe to Push Alerts →</a>
                     <p style="margin:10px 0 0;font-size:11px;color:#6b7280">Download ntfy: <a href="https://apps.apple.com/app/ntfy/id1625396347" style="color:#2563eb">iOS App Store</a> · <a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" style="color:#2563eb">Google Play</a> · <a href="https://ntfy.sh" style="color:#2563eb">Web browser</a></p>
                   </div>`
                : `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:16px 20px;margin:24px 0 0">
                     <p style="margin:0 0 8px;font-size:13px;font-weight:bold;color:#166534">📲 Optional: Enable Instant Push Notifications</p>
                     <p style="margin:0 0 10px;font-size:13px;color:#374151">As well as this email, you can receive an <strong>instant push notification</strong> on your phone the moment any alarm fires — even on a locked screen, with no delay.</p>
                     <p style="margin:0 0 10px;font-size:13px;color:#374151"><strong>To set this up:</strong></p>
                     <ol style="margin:0 0 12px 20px;padding:0;font-size:13px;color:#374151;line-height:1.8">
                       <li>Download the free <strong>ntfy app</strong> (links below)</li>
                       <li>Open the app and tap <strong>Subscribe to topic</strong></li>
                       <li>Choose a private topic name — anything memorable, e.g. <em>jane-safety-alerts</em></li>
                       <li>Share that topic name with <strong>${_hWorkerFirst}</strong> so ${_hWho} can enter it in ${_hWhose} safety app</li>
                     </ol>
                     <p style="margin:0 0 4px;font-size:11px;color:#6b7280">Download ntfy: <a href="https://apps.apple.com/app/ntfy/id1625396347" style="color:#16a34a">iOS App Store</a> · <a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" style="color:#16a34a">Google Play</a> · <a href="https://ntfy.sh" style="color:#16a34a">Web browser</a></p>
                     <p style="margin:4px 0 0;font-size:11px;color:#6b7280">ntfy is free and open source. Topics are private — nobody can find yours unless you share the name.</p>
                   </div>`)
            : '';
        return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%">

      <!-- Header -->
      <tr><td style="background:${headerColour};color:#fff;padding:24px 28px;border-radius:8px 8px 0 0">
        <div style="font-size:11px;font-weight:bold;letter-spacing:3px;opacity:0.85;text-transform:uppercase;margin-bottom:6px">OTG Lone Worker Safety</div>
        <div style="font-size:22px;font-weight:bold">${headerEmoji} ${_h_(statusLabel)}</div>
      </td></tr>

      <!-- Body -->
      <tr><td style="background:#fff;padding:28px;border-radius:0 0 8px 8px">

        <p style="margin:0 0 20px">${salutation}</p>
        <p style="margin:0 0 20px">You are receiving this message because you are listed as <strong>${_hWorkerName}</strong>'s emergency contact.</p>

        <h2 style="font-size:14px;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:#374151;border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin:0 0 12px">What Has Happened</h2>
        <p style="margin:0 0 6px">${whatHappened}</p>
        ${notes ? `<p style="margin:8px 0 0;color:#6b7280;font-style:italic">&ldquo;${_hNotes}&rdquo;</p>` : ''}

        <h2 style="font-size:14px;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:#374151;border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin:24px 0 12px">Worker Details</h2>
        <table cellpadding="0" cellspacing="0">
          <tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap">Name:</td><td style="padding:4px 0"><strong>${_hWorkerName}</strong></td></tr>
          <tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap">Phone:</td><td style="padding:4px 0">${workerPhoneLink}</td></tr>
        </table>

        <h2 style="font-size:14px;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:#374151;border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin:24px 0 12px">${isTravel ? 'Travel Locations' : 'Last Known Location'}</h2>
        ${isTravel ? travelLocationBlock : `<table cellpadding="0" cellspacing="0">${locationBlock}</table>`}

        <h2 style="font-size:14px;font-weight:bold;text-transform:uppercase;letter-spacing:1px;color:#374151;border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin:24px 0 12px">What You Should Do Now</h2>
        <ol style="margin:0 0 0 20px;padding:0;line-height:1.8">${actionSteps}</ol>

        ${noteToContact ? `
        <div style="background:#fef9c3;border-left:4px solid #eab308;padding:14px 16px;margin:24px 0 0;border-radius:0 6px 6px 0">
          <p style="margin:0;font-size:13px;color:#78350f">${noteToContact}</p>
        </div>` : ''}

        ${ntfySubscribeBlock}

        <hr style="border:none;border-top:1px solid #e5e7eb;margin:28px 0">
        <table cellpadding="0" cellspacing="0" style="font-size:12px;color:#6b7280;width:100%">
          <tr><td style="padding:2px 12px 2px 0;white-space:nowrap">Status:</td><td>${_h_(statusLabel)}</td></tr>
          <tr><td style="padding:2px 12px 2px 0;white-space:nowrap">Battery:</td><td>${_hBattery}</td></tr>
          <tr><td style="padding:2px 12px 2px 0;white-space:nowrap">Sent at:</td><td>${sentAt}</td></tr>
        </table>

      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
    };

    // ── EMAIL ROUTING ──────────────────────────────────────────────────────
    // Send each contact a personalised email (correct "Dear [Name]" salutation).
    const contactPairs = [
        { email: p['Emergency Contact Email'],   name: p['Emergency Contact Name'],   ntfy: p['Emergency Contact Ntfy']   },
        { email: p['Escalation Contact Email'],  name: p['Escalation Contact Name'],  ntfy: p['Escalation Contact Ntfy']  }
    ].filter(c => c.email && c.email.includes('@'));

    contactPairs.forEach(contact => {
        const subject  = _alertTitle;   // __46_ (R36)
        const htmlBody = buildHtml(contact.name, contact.ntfy);
        try {
            MailApp.sendEmail({ to: contact.email, subject, htmlBody });
        } catch (mailErr) {
            console.error("ALERT EMAIL FAILED: " + mailErr.toString());
            try {
                const failCount = parseInt(sp.getProperty('DAILY_FAIL_COUNT') || '0', 10);
                sp.setProperty('DAILY_FAIL_COUNT', String(failCount + 1));
                sp.setProperty('LAST_FAIL_DETAIL',
                    `${new Date().toISOString()} | Worker: ${workerName} | ${mailErr.toString().substring(0, 200)}`);
            } catch (propErr) { console.error("Could not write fail counter: " + propErr.toString()); }
        }
    });

    // ── SMS ROUTING ────────────────────────────────────────────────────────
    if (CONFIG.SMS_PROVIDER && CONFIG.SMS_PROVIDER !== 'none' && !CONFIG.SMS_PROVIDER.includes('%%')) {
        const numbers = [
            p['Emergency Contact Number'] || p['Emergency Contact Phone'],
            p['Escalation Contact Number'] || p['Escalation Contact Phone']
        ].map(n => _cleanPhone(n)).filter(n => n);

        // SMS must not contain URLs (Textbelt rejects them). Reverse-geocode the
        // coordinates to a short address instead. Falls back to raw lat,lng if
        // Nominatim is unavailable. Email and ntfy retain the full gpsLink above.
        // __43_: computed here, only when an SMS is actually going out.
        const gpsSmsTxt = (hasGPS && numbers.length)
            ? ((_gpsAt ? `Last seen ${_clockText_(_gpsAt)}: ` : 'Location: ') + reverseGeocode_(rawGPS.trim()))   // __47_ (R51)
            : (isTravel ? 'Location: not reported since the trip started' : (_siteFix ? 'Location: the site (no live position)' : 'Location: Not available'));
        const _smsPlace = isTravel ? `Heading to: ${_isGeneralTrip ? 'not given' : locationName}` : `Site: ${locationName}`;   // __47_ (R51)
        const smsBody = `ALERT: ${_smsLabel}\nWorker: ${workerName}\n${_smsPlace}\nPhone: ${workerPhone}\n${gpsSmsTxt}`;// __46_ (R36, Decision 4: no emoji)
        Logger.log('[SMS] Preparing to send. Body: "' + smsBody + '"');
        numbers.forEach(num => { try { _sendSms_(num, smsBody); } catch(e) { _logSmsResult_(num, smsBody, e.toString(), true); } });
    }
    // __69_ (S177-Q1, S177-T2): after the last send - every failed push to a contact is recorded (never for a TEST).
    if (_pushFails.length && !status.includes('TEST_ALERT'))
        _pushFailRecord_('alarmpush', workerName, _pushFails, _alertTitle,
                         { primary: /@/.test(String(p['Emergency Contact Email'] || '')), escalation: /@/.test(String(p['Escalation Contact Email'] || '')) });

}

// __73_ (S218, 10 Dec 2026): S218-D1 (only a PIN clear or HQ ends a DURESS), S215-D1 (no "Call worker" on any duress alert),
// S216-D2 / S218-D2 (DURESS first in every alert that follows one), Request B (the worker's first name, not they / their),
// backend S214R-F1 (the duress flag never comes from a post), S214R-N5. Design: claude/S218_design_check_73.md.

// __73_ (Request B): the worker's first name for contact alerts. The first word of the Staff column A name (the name the phone
// posts), after any leading title (Rev, Revd, Fr, Dr, Mrs, Canon ... and "The"); a given name starting "Te" keeps its next word
// (Te Aroha). A title followed by one word only (Rev Smith, Father Brown) gives the whole name as typed. '' when there is no name.
const FIRST_NAME_TITLES = /^(?:the|mr|mrs|ms|miss|mx|dr|rev|revd|reverend|fr|father|sr|sister|br|brother|pastor|canon|ven|venerable|archdeacon|bishop|prof|professor|sir|dame|lady|lord|capt|captain|major|elder|deacon|imam|rabbi)\.?$/i;
function _firstName_(name) {
    const w = String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!w.length) return '';
    let i = 0;
    while (i < w.length && FIRST_NAME_TITLES.test(w[i])) i++;
    if (i > 0 && w.length - i < 2) return w.join(' ').substring(0, 60);   // only titles, or a title and one word: as typed
    let f = w[i];
    if (/^te$/i.test(f) && i + 1 < w.length) f += ' ' + w[i + 1];
    return f.substring(0, 40);
}

// __73_ (S216-D2, S218-D2, wording Russell 10 Dec): the first line of every alert that follows a DURESS.
function _duressLead_(first) {
    return 'DURESS still open - ' + (first || 'the worker') + ' has not cleared it.';
}

/**
 * REVERSE GEOCODE HELPER
 * Converts a "lat,lng" coordinate string to a short human-readable address
 * (road + suburb) using the Nominatim OSM API.
 *
 * Returns a formatted address string on success, or the raw "lat, lng"
 * coordinate string on any failure (network error, no result, missing fields).
 *
/**
 * getW3wAddress_ — converts a GPS coordinate pair to a what3words address.
 *
 * Requires CONFIG.W3W_API_KEY to be set (Business or charity plan).
 * The Free plan does not support coordinate conversion — this function
 * returns null silently if the key is absent or the API call fails.
 *
 * @param  {number} lat
 * @param  {number} lng
 * @return {string|null}  e.g. "///filled.count.soap", or null on failure/no key
 */
function getW3wAddress_(lat, lng) {
    try {
        const key = CONFIG.W3W_API_KEY;
        if (!key || key.includes('%%') || key.length < 8) return null;
        const url = `https://api.what3words.com/v3/convert-to-3wa?coordinates=${lat},${lng}&key=${encodeURIComponent(key)}`;
        const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
        if (resp.getResponseCode() !== 200) return null;
        const json = JSON.parse(resp.getContentText());
        return json.words ? `///${json.words}` : null;
    } catch (e) {
        console.warn('getW3wAddress_ failed: ' + e.message);
        return null;
    }
}

/**
 * Used to produce SMS-safe location text — no URLs, no map links.
 *
 * @param  {string} rawGPS  - Coordinate string in "lat,lng" format
 * @return {string}         - "Road Name, Suburb" or "lat, lng" fallback
 */
function reverseGeocode_(rawGPS) {
    try {
        const parts = rawGPS.trim().split(',');
        if (parts.length < 2) return rawGPS.trim();
        const lat = parts[0].trim();
        const lng = parts[1].trim();

        const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&addressdetails=1`;
        const response = UrlFetchApp.fetch(url, {
            headers: { 'User-Agent': 'OTG-AppSuite/1.0 (lone-worker-safety)' },
            muteHttpExceptions: true
        });

        if (response.getResponseCode() !== 200) return `${lat}, ${lng}`;

        const data = JSON.parse(response.getContentText());
        if (!data || !data.address) return `${lat}, ${lng}`;

        const addr   = data.address;
        const road   = addr.road || addr.pedestrian || addr.footway || '';
        // NZ suburb structures vary — try each in order of specificity
        const suburb = addr.suburb || addr.quarter || addr.village
                     || addr.town  || addr.city_district || '';

        if (!road && !suburb) return `${lat}, ${lng}`;
        if (!road)   return suburb;
        if (!suburb) return road;
        return `${road}, ${suburb}`;

    } catch (e) {
        console.error('reverseGeocode_ failed: ' + e.message);
        // Fall back to raw coordinates so the SMS still contains location info
        return rawGPS.trim();
    }
}

/**
 * NTFY PUSH NOTIFICATION HELPER
 * Posts a push notification to a contact's ntfy topic.
 * The ntfy app on their phone receives it instantly, bypassing email latency.
 *
 * @param {string} topic    - The contact's private ntfy topic string (e.g. "alice-safety-7x9k2")
 * @param {string} title    - Notification title (shown in bold on lock screen)
 * @param {string} message  - Notification body text
 * @param {string} priority - ntfy priority: "min","low","default","high","urgent"
 * @param {string} tags     - Comma-separated ntfy emoji tags (e.g. "rotating_light,red_circle")
 *
 * Silently skipped if topic is blank or NTFY_SERVER is not configured.
 * All errors are caught — a failed push must never prevent email/SMS from sending.
 */
function _sendNtfy(topic, title, message, priority, tags, extra) {
    if (!topic || topic.trim() === '') return;
    const server = (CONFIG.NTFY_SERVER && !CONFIG.NTFY_SERVER.includes('%%'))
        ? CONFIG.NTFY_SERVER.replace(/\/$/, '')
        : 'https://ntfy.sh';

    // Proxy routing: if NTFY_PROXY_URL is configured, route through the PHP proxy
    // (which has a clean IP not subject to ntfy.sh fail2ban on the trigger path).
    // Self-hosted ntfy users set NTFY_SERVER instead and leave these blank.
    const proxyUrl    = (CONFIG.NTFY_PROXY_URL    && !CONFIG.NTFY_PROXY_URL.includes('%%'))
        ? CONFIG.NTFY_PROXY_URL.replace(/\/$/, '')    : '';
    const proxySecret = (CONFIG.NTFY_PROXY_SECRET && !CONFIG.NTFY_PROXY_SECRET.includes('%%'))
        ? CONFIG.NTFY_PROXY_SECRET : '';

    const fetchUrl     = proxyUrl ? `${proxyUrl}/${topic.trim()}` : `${server}/${topic.trim()}`;
    const extraHeaders = (proxyUrl && proxySecret) ? { 'X-Proxy-Secret': proxySecret } : {};

    const via = proxyUrl ? 'proxy' : 'direct';
    try {
        const response = UrlFetchApp.fetch(fetchUrl, {
            method: 'post',
            headers: {
                'Title':    title,
                'Priority': priority || 'default',
                'Tags':     tags    || 'bell',
                ...((extra && extra.click)   ? { 'Click':   extra.click }   : {}),   // __46_ (R40)
                ...((extra && extra.actions) ? { 'Actions': extra.actions } : {}),
                ...extraHeaders
            },
            payload:            message,
            muteHttpExceptions: true
        });
        const code = response.getResponseCode();
        if (code >= 200 && code < 300) {
            console.log(`ntfy push sent to topic: ${topic}${proxyUrl ? ' (via proxy)' : ''}`);
            return { ok: true,  code, via };
        } else {
            console.warn(`ntfy push rejected for topic "${topic}": HTTP ${code}`);
            return { ok: false, code, via };
        }
    } catch (e) {
        console.error(`ntfy push failed for topic "${topic}": ${e.toString()}`);
        return { ok: false, code: null, via, error: e.toString() };
    }
}


/**
 * DEAD-MAN'S SWITCH PING
 * Fires a silent HTTP GET to the Healthchecks.io check URL after every
 * successful checkOverdueVisits() run. If Healthchecks.io doesn't receive
 * a ping within the configured grace window (~35 min), it emails the admin
 * to report that the escalation engine has gone silent.
 *
 * Skipped silently if HEALTHCHECK_URL is blank or not yet configured.
 * All errors are caught — a failed ping must never crash the escalation engine.
 */
function _pingHealthcheck() {
    const url = CONFIG.HEALTHCHECK_URL;
    if (!url || url.includes('%%') || url.length < 10) return;
    try {
        UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true });
        console.log('Healthcheck ping sent.');
    } catch (e) {
        console.warn('Healthcheck ping failed (non-critical): ' + e.toString());
    }
}

function checkOverdueVisits() {
    // __43_ (F86-2): two locks, two jobs.
    //  1. Overlap guard (document lock, or a CacheService marker): two minute-runs never overlap while a slow send is
    //     still going. tryLock(0) - skip, never queue. Before __43_ the SCRIPT lock did this job, so a checker run was
    //     also skipped whenever a doPost held it.
    //  2. The script lock (shared with doPost) is held only to read the sheet, claim col AA and write col A/K/L.
    //     Alerts go out after it is released. Session 86: holding it through the step 1 send (about 9 s, two contacts)
    //     made a phone OVERDUE ALARM wait 9,559 ms of its 10,000 ms limit.
    _settingsReset_();   // __48_: Settings are read once per execution
    const guard = _checkerGuardAcquire_();
    if (!guard) { console.log('[checkOverdueVisits] Skipped - another checker run is still going.'); return; }
    try {
        const lock = LockService.getScriptLock();
        const _w0 = Date.now();
        let got = false;
        try { got = lock.tryLock(CHECKER_LOCK_WAIT_MS); } catch (_) { got = false; }
        const lockWaitMs = Date.now() - _w0;
        if (!got) {
            _audit_('checker:lock-busy', '', '', '', '', '', '', 'script lock not obtained within ' + CHECKER_LOCK_WAIT_MS +
                    ' ms - run skipped, the next minute retries');
            return;
        }
        const sends = [];
        _CHECKER_ADMIN = [];   // __59_ (P2-5): HQ alerts queued under the lock, sent after it is released
        _CHECKER_ANC = [];     // __65_ (S148R-D1): "ALARM NOT CLEARED" retries queued under the lock, sent after it
        const warns = [];   // __48_ (R04): reminders to workers' own phones, sent after the contact alerts
        let completed = false, lockHeldMs = 0;
        const _h0 = Date.now();
        try {
            completed = _checkOverdueLocked_(sends, warns);
            _ladderSendingFlags_(sends, true); // All Clears for these workers wait until the alerts have gone
        } finally {
            // __38_: commit pending sheet writes before the next execution can take the lock.
            try { SpreadsheetApp.flush(); } catch (_) {}
            lockHeldMs = Date.now() - _h0;
            lock.releaseLock();
        }
        // ---- lock released: send ----
        _runLadderSends_(sends);
        _ancRunSends_();   // __65_ (S148R-D1): after the contact alerts, before the worker reminders; never throws
        _runWarnSends_(warns);   // __48_ (R04): after the contact alerts, never before; hard rule re-checked per send
        const _adm = _CHECKER_ADMIN || []; _CHECKER_ADMIN = null;   // __59_ (P2-5)
        _adm.forEach(function (f) { try { f(); } catch (err) { _audit_('checker:admin-send-FAILED', '', '', '', '', '', '', String(err).substring(0, 160)); } });
        if (sends.length) {
            _audit_('checker:lock', '', '', '', '', '', '', 'lockWait=' + lockWaitMs + 'ms lockHeld=' + lockHeldMs + 'ms sends=' +
                    sends.length + ' (sent after lock release) guard=' + guard.kind);
        }
        // Ping dead-man's switch — confirms the escalation engine ran to completion.
        // Only fires here (after the loop) so a crash or early return leaves Healthchecks
        // without a ping, which it correctly interprets as a system failure.
        if (completed) _pingHealthcheck();
        _engineWatchEnsure_();   // __60_ (F116-5): at most hourly, after the alerts; never throws
    } finally {
        _checkerGuardRelease_(guard);
    }
}

/**
 * __43_: the checker's decisions, run while the script lock is held. Claims and sheet writes happen here; the alerts
 * are pushed onto `sends` and go out after the lock is released (_runLadderSends_). Returns false on an early return
 * (no Visits sheet), true when the loop ran.
 */
function _checkOverdueLocked_(sends, warns) {
    // Record successful trigger execution time for health email reporting
    try { sp.setProperty('LAST_TRIGGER_TIME', new Date().toISOString()); } catch(e) {}
    _settingsEnsure_();   // __48_: Settings tab with defaults (at most hourly; never throws)
    const warnCtx = {};   // __48_ (R04): Settings and Staff topics, loaded only when a reminder is due

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Visits');
    if(!sheet) return false;
    const data = sheet.getDataRange().getValues();
    _visitsHeaderCheck_(data[0]);   // __61_ (P2-4): never throws, never changes this run; HQ told at once
    const now = new Date();
    const latest = {};
    // __59_ (P2-8, S115-F4): the shared row finder rule - PRE_VISIT / DATA_ENTRY_ONLY records skipped (a pre-visit record
    // used to hide an open visit from this checker), names matched ignoring case and outer spaces, newest col A time.
    const _lrMap = _rfLatestRowsFromData_(data);
    Object.keys(_lrMap).forEach(function (k) {
        const r = _lrMap[k], row = data[r - 1];
        latest[String(row[2])] = { r: r, time: new Date(row[0]), rowData: row };
    });
    
    Object.keys(latest).forEach(worker => {
        try {
            const entry = latest[worker].rowData;
            const status = String(entry[10]); 
            const dueTimeStr = entry[20]; 
            const isClosed = status.includes("DEPARTED") || status.includes("COMPLETED") || status.includes("DATA_ENTRY_ONLY") || status.includes("USER_SAFE");
            
            // __63_ (BE1, F144-1): an open alarm row with no due time (PANIC / DURESS / SOS raised with no visit running)
            // repeats at +5 and sends a final notice at +10 (col AA, keyed to the alarm's start). Before, it was skipped.
            if (!isClosed && !dueTimeStr && _alarmRank_(status) >= 4) {
                _idleAlarmLadder_(sheet, latest[worker].r, entry, worker, status, now, sends);
                return;
            }
            // __62_ (F125-8): an open VISIT row with a blank due time was skipped here without a word, so nothing would alert
            // the contacts. Same HQ alert as an unreadable due time. Rows that legitimately have no due time are left alone.
            if (!isClosed && !dueTimeStr && _dueNeeded_(status)) {
                console.error('[checkOverdueVisits] Blank due time for ' + worker + ' (' + status + ')');
                try { sp.setProperty('LAST_DUE_PARSE_ERROR', new Date().toISOString() + ' | ' + worker + ' | col U is blank (' + status.substring(0, 40) + ')'); } catch (_) {}
                _dueErrorAlert_(worker, latest[worker].r, entry, dueTimeStr);
                return;
            }
            if(!isClosed && dueTimeStr) {
                let due = new Date(dueTimeStr);   // __50_ (R03): let - a missed welfare check brings it forward
                // A12 (session 72): an unreadable due time used to give NaN and silently never
                // escalate. Record it so the daily health email reports it.
                if (isNaN(due.getTime())) {
                    console.error('[checkOverdueVisits] Unreadable due time for ' + worker + ': ' + dueTimeStr);
                    try { sp.setProperty('LAST_DUE_PARSE_ERROR', new Date().toISOString() + ' | ' + worker + ' | col U = "' + String(dueTimeStr).substring(0, 60) + '"'); } catch (_) {}
                    _dueErrorAlert_(worker, latest[worker].r, entry, dueTimeStr);   // __59_ (P2-5): HQ told at once, not only in the daily email
                    return;
                }
                // A12: String() - Sheets may store Notes as a number or date, and .includes()
                // on those threw, skipping this worker every minute.
                const isCritical = String(entry[11] || '').includes("[CRITICAL_TIMING]");
                // __50_ (R03): server-side welfare check. A welfare check not answered makes the visit overdue from that moment:
                // the ladders below then run from the effective due time (col AA claims keyed to it). Also queues the welfare
                // push to the worker's own phone at the welfare time. Its own try/catch: a welfare problem never stops the
                // escalation for the visit's own due time.
                let _wf = null;
                try { _wf = _welfareCheck_(sheet, latest[worker].r, entry, worker, due, status, isCritical, warns, warnCtx); }
                catch (wfErr) { _audit_('welfare:error', worker, latest[worker].r, status, '', '', '', String(wfErr).substring(0, 200) + ' - the visit due time still escalates'); }
                if (_wf) due = _wf.eff;
                const diffMins = (now - due) / 60000;

                // __48_ (R04): reminder to the worker's own phone (W1 at due - 5, W2 at due + grace - 3). Decided and
                // claimed in col Z here, sent after the lock is released and after the contact alerts. Its own
                // try/catch: a reminder problem never stops the contact escalation below.
                if (warns) {
                    try { _warnCheck_(sheet, latest[worker].r, entry, worker, due, diffMins, isCritical, status, warns, warnCtx); }
                    catch (wErr) { _audit_('warn:error', worker, latest[worker].r, status, '', '', '', String(wErr).substring(0, 200) + ' - escalation unaffected'); }
                }

                // 1. CRITICAL TIMING: own three-step ladder, both contacts every step.
                //    Step 1 at due, step 2 at due + 5, step 3 (final notice) at due + 10,
                //    then no further server alerts. Steps advance by what col K shows has
                //    already been sent, so a late or skipped trigger still sends them in
                //    order, one per run. Critical rows ALWAYS return here and never enter
                //    the standard 15/30/45/60 ladder (A2 fix - the 30/45 tiers used to
                //    overwrite col K and re-fire this alert every minute).
                if (isCritical) {
                    if (diffMins >= 0) {
                        // __38_ (F74-1): the ladder's memory lives in col AA, keyed to the due time.
                        // On 15 Oct col K went FINAL NOTICE -> REPEAT with no backend writer (proven
                        // from cell edit history) and FINAL NOTICE was sent twice, because the ladder
                        // took its step from col K. Col AA is authoritative once it holds an entry for
                        // THIS due time; col K is used only when it does not (rows open before __38_
                        // was deployed). A new due time (visit extended, A11) starts a fresh ladder.
                        const rowNum  = latest[worker].r;
                        const dueIso  = due.toISOString();
                        const memRaw  = String(entry[LADDER_MEM_COL - 1] || '');
                        // __42_ (B1): col K is a fallback ONLY for a legacy row with no col AA entry at all.
                        // A col AA entry for a different due time means a fresh ladder (step 0) - before,
                        // it fell back to col K, which could hold an older due time's step.
                        const mem     = _ladderMemInfo_(memRaw, dueIso);
                        const memStep = mem.same ? Math.min(mem.step, 3) : 0;
                        const kStep   = _ladderStepFromStatus_(status);
                        const sent    = mem.has ? memStep : kStep;
                        let next = 0;
                        if (sent === 0) {
                            if (mem.has) next = 1;                                 // __42_: fresh ladder for this due time
                            else if (!status.includes("EMERGENCY")) next = 1;      // legacy row: unchanged step 1 rule
                        } else if (sent === 1) {
                            if (diffMins >= 5) next = 2;
                        } else if (sent === 2) {
                            if (diffMins >= 10) next = 3;
                        }
                        // __42_: no mismatch noise while col K holds PANIC/DURESS (B1 leaves it there on purpose).
                        const mismatch = memStep > 0 && kStep !== memStep && _alarmRank_(status) < 4;
                        if (next || mismatch || sent < 3) {
                            _audit_('ladder', worker, rowNum, status, next ? LADDER_STATUSES[next - 1] : '', '', '',
                                    'diff=' + diffMins.toFixed(1) + 'm AA="' + memRaw + '" sent=' + sent + (mem.has ? '' : ' (legacy: from col K)') +
                                    (next ? ' -> sending step ' + next : ' -> nothing due') +
                                    (mismatch ? ' | MISMATCH: col K step ' + kStep + ' vs col AA step ' + memStep : ''));
                        }
                        if (next) {
                            // Claim before send: record the step BEFORE alerting so a repeat run cannot
                            // resend it. A failed claim never blocks the alert (a duplicate beats a miss).
                            const claimVal = _ladderMemClaim_(sheet, rowNum, due, next, 'ladder', worker);
                            // __43_: col A/K/L written now (under the lock); the alerts go out after release.
                            sends.push({ src: 'ladder', worker: worker, rowNum: rowNum, step: next, status: LADDER_STATUSES[next - 1],
                                         claimVal: claimVal, job: _welfareJob_(_escalationWrite_(sheet, entry, LADDER_STATUSES[next - 1], true, rowNum), _wf) });
                        } else if (_ladderResendDue_(mem, now.getTime())) {
                            // __43_: this step was claimed 3+ minutes ago and its alerts never confirmed sent (the run died
                            // or the send threw). Send it again, once. No sheet writes besides the new claim.
                            const rs = Math.min(mem.step, 3);
                            _audit_('ladder:resend', worker, rowNum, status, LADDER_STATUSES[rs - 1], '', '',
                                    'step ' + rs + ' claimed at ' + new Date(mem.claimMs).toISOString() + ' was never marked sent - re-sending once');
                            const claimVal = _ladderMemClaim_(sheet, rowNum, due, rs, 'ladder', worker, null, true);
                            sends.push({ src: 'ladder', worker: worker, rowNum: rowNum, step: rs, status: LADDER_STATUSES[rs - 1], resend: true,
                                         claimVal: claimVal, job: _welfareJob_(_escalationPayload_(sheet, entry, LADDER_STATUSES[rs - 1], true), _wf) });
                        }
                    }
                    return;
                }

                // 2. STANDARD: 15/30/45/60 min escalations
                // __42_ (B1, A7): the ladder's memory is col AA, keyed to the due time and claimed before
                // the alert is sent - the same rule as Critical Timing. Before, it was col K, so a PIN clear
                // or any status written over the tier text re-sent a tier, and the tier text overwrote
                // PANIC/DURESS. Col K is read only for a legacy row with NO col AA entry at all; a col AA
                // entry for a different due time (extended, or a PIN clear after due) is a fresh ladder.
                // The tier windows are unchanged: one tier per window, the one matching the time overdue.
                {
                    const rowNum  = latest[worker].r;
                    const dueIso  = due.toISOString();
                    const memRaw  = String(entry[LADDER_MEM_COL - 1] || '');
                    const mem     = _ladderMemInfo_(memRaw, dueIso);
                    const sent    = mem.has ? (mem.same ? mem.step : 0) : _ladderStepFromStdStatus_(status);
                    // __45_ (F89-3, Decision 1 = b): tier 1 at the grace period (CONFIG.ESCALATION_MINUTES, the same Factory
                    // field the phone uses), then every 15 minutes. A 15-minute grace gives the old 15/30/45/60.
                    const _g      = _graceMinutes_();
                    const target  = diffMins >= _g + 45 ? 4 : diffMins >= _g + 30 ? 3 : diffMins >= _g + 15 ? 2 : diffMins >= _g ? 1 : 0;
                    if (target > sent) {
                        _audit_('ladder-std', worker, rowNum, status, LADDER_STD_STATUSES[target - 1], '', '',
                                'diff=' + diffMins.toFixed(1) + 'm AA="' + memRaw + '" sent=' + sent +
                                (mem.has ? '' : ' (legacy: from col K)') + ' -> sending step ' + target);
                        const claimVal = _ladderMemClaim_(sheet, rowNum, due, target, 'ladder-std', worker, LADDER_STD_LABELS);
                        // __43_: sheet written now; the alert goes out after the lock is released.
                        sends.push({ src: 'ladder-std', worker: worker, rowNum: rowNum, step: target, status: LADDER_STD_STATUSES[target - 1],
                                     claimVal: claimVal, job: _welfareJob_(_escalationWrite_(sheet, entry, LADDER_STD_STATUSES[target - 1], target === 4, rowNum), _wf) });
                    } else if (target >= 1 && target === sent && _ladderResendDue_(mem, now.getTime())) {
                        // __43_: claimed 3+ minutes ago, never confirmed sent - re-send once.
                        const rs = mem.step;
                        _audit_('ladder-std:resend', worker, rowNum, status, LADDER_STD_STATUSES[rs - 1], '', '',
                                'step ' + rs + ' claimed at ' + new Date(mem.claimMs).toISOString() + ' was never marked sent - re-sending once');
                        const claimVal = _ladderMemClaim_(sheet, rowNum, due, rs, 'ladder-std', worker, LADDER_STD_LABELS, true);
                        sends.push({ src: 'ladder-std', worker: worker, rowNum: rowNum, step: rs, status: LADDER_STD_STATUSES[rs - 1], resend: true,
                                     claimVal: claimVal, job: _welfareJob_(_escalationPayload_(sheet, entry, LADDER_STD_STATUSES[rs - 1], rs === 4), _wf) });
                    }
                }
            }
        } catch (err) { console.error(`Escalation Error: ${err.toString()}`); }
    });
    _ancRetryCheck_(data, now);   // __65_ (S148R-D1): due "ALARM NOT CLEARED" retries, checked against the rows just read
    return true;
}

/**
 * __43_: send the ladder alerts queued by _checkOverdueLocked_, with the script lock released. Each send is timed and
 * audited; those that returned are marked '|SENT' in col AA under one short lock. A send that throws is left unmarked
 * and the next runs re-send it once after LADDER_RESEND_AFTER_MS (a duplicate beats a miss).
 */
function _runLadderSends_(sends) {
    if (!sends || !sends.length) return;
    const done = [];
    sends.forEach(function (s) {
        const t0 = Date.now();
        try {
            triggerAlerts(s.job.payload, s.job.type);
            done.push(s);
            _audit_(s.src + ':sends-complete', s.worker, s.rowNum, '', s.status, '', '',
                    'step ' + s.step + (s.resend ? ' (re-send)' : '') + ' alerts returned after ' + (Date.now() - t0) + 'ms (lock released)' +
                    (s.job.payload && s.job.payload['Contact Scope'] === 'primary' ? ' - primary contact only' : ''));   // __45_ (F89-1)
        } catch (err) {
            _audit_(s.src + ':send-FAILED', s.worker, s.rowNum, '', s.status, '', '',
                    'step ' + s.step + ' threw after ' + (Date.now() - t0) + 'ms: ' + String(err).substring(0, 200) +
                    ' - left unmarked, re-sent once after ' + (LADDER_RESEND_AFTER_MS / 60000) + ' min');
        }
    });
    if (done.length) {
        _withShortLock_('ladder:mark-sent', function (got) {
            if (!got) return; // unmarked: re-sent once later (a duplicate beats a miss)
            const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
            if (sh) done.forEach(function (s) { _ladderMarkSent_(sh, s); });
        });
    }
    _ladderSendingFlags_(sends, false);
}

/** __43_: per-worker "ladder alerts in flight" flag (CacheService, 2 min). All Clear waits while it is set. */
function _ladderSendingFlags_(sends, on) {
    try {
        const cache = CacheService.getScriptCache();
        const seen = {};
        (sends || []).forEach(function (s) {
            if (seen[s.worker]) return;
            seen[s.worker] = 1;
            cache.put(_sendingKey_(s.worker), on ? '1' : '0', on ? 120 : 1);
        });
    } catch (_) {}
}
function _sendingKey_(worker) { return 'SENDING_' + String(worker || '').substring(0, 200); }

/**
 * __43_: one checker run at a time. Document lock where Apps Script provides one; otherwise a CacheService marker
 * (2-minute expiry, not atomic - col AA claims still stop a duplicate step). Returns null when another run holds it.
 */
function _checkerGuardAcquire_() {
    try {
        const dl = LockService.getDocumentLock();
        if (dl) return dl.tryLock(0) ? { kind: 'doc', lock: dl } : null;
    } catch (_) {}
    try {
        const c = CacheService.getScriptCache();
        if (c.get('CHECKER_RUNNING') === '1') return null;
        c.put('CHECKER_RUNNING', '1', 120);
        return { kind: 'cache', cache: c };
    } catch (_) {}
    return { kind: 'none' };
}
function _checkerGuardRelease_(g) {
    if (!g) return;
    try {
        if (g.kind === 'doc') g.lock.releaseLock();
        else if (g.kind === 'cache') g.cache.put('CHECKER_RUNNING', '0', 1);
    } catch (_) {}
}

/**
 * OBSERVABILITY HEALTH EMAIL
 * Run on a daily time-based trigger (e.g. 07:00 each morning).
 * Also available from the OTG Admin menu for manual execution.
 *
 * Reports:
 *   - Visit count in the last 24 hours
 *   - Escalation alerts dispatched in the last 24 hours
 *   - Failed alert emails (tracked via PropertiesService DAILY_FAIL_COUNT)
 *   - Timestamp of the last successful checkOverdueVisits() trigger run
 *   - Any workers with an open visit older than 24 hours (likely a missed departure)
 */
function sendHealthEmail() {
    // __50_ (R62): the Audit trim is its own step, BEFORE the email, so a failed email (quota, outage) cannot skip it.
    _settingsReset_();
    const _trim = _auditTrimStep_();
    _jobRun_('sendHealthEmail', function () { return _sendHealthEmailImpl_(_trim); });
}

function _sendHealthEmailImpl_(trim) {
    _settingsReset_();   // __48_: Settings are read once per execution
    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const tz = CONFIG.TIMEZONE || 'UTC';
    const fmtTime = d => _ampm_(Utilities.formatDate(new Date(d), tz, "dd MMM yyyy, h:mm a z"));   // __47_ (R46)

    // --- 1. Read Visits sheet ---
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Visits');

    let visitCount = 0;
    let escalationCount = 0;
    const stalledVisits = []; // Open visits that started > 24h ago

    const ESCALATION_STATUSES = ['OVERDUE', 'EMERGENCY', 'PANIC', 'SOS', 'DURESS'];
    const CLOSED_STATUSES     = ['DEPARTED', 'COMPLETED', 'DATA_ENTRY_ONLY', 'USER_SAFE'];

    if (sheet && sheet.getLastRow() > 1) {
        const data = sheet.getDataRange().getValues();
        // Track the most recent row per worker to detect stalled open visits
        const latestRowPerWorker = {};

        for (let i = 1; i < data.length; i++) {
            const row       = data[i];
            const rowTime   = new Date(row[0]);   // col A: Timestamp
            const worker    = String(row[2]);      // col C: Worker Name
            const status    = String(row[10]);     // col K: Alarm Status

            // Count visits and escalations in the last 24h
            if (rowTime > oneDayAgo) {
                visitCount++;
                if (ESCALATION_STATUSES.some(s => status.toUpperCase().includes(s))) {
                    escalationCount++;
                }
            }

        }
        // __59_ (P2-8): the latest row per worker by the shared finder rule (records skipped) for stall detection
        const _hm = _rfLatestRowsFromData_(data);
        Object.keys(_hm).forEach(function (k) {
            const row = data[_hm[k] - 1];
            latestRowPerWorker[String(row[2])] = { time: new Date(row[0]), status: String(row[10]), location: String(row[12]) };
        });

        // Flag workers whose latest row is open and older than 24h
        Object.keys(latestRowPerWorker).forEach(worker => {
            const entry = latestRowPerWorker[worker];
            const isClosed = CLOSED_STATUSES.some(s => entry.status.toUpperCase().includes(s));
            if (!isClosed && entry.time < oneDayAgo) {
                stalledVisits.push({
                    worker:   worker,
                    since:    fmtTime(entry.time),
                    status:   entry.status,
                    location: entry.location
                });
            }
        });
    }

    // --- 2. Read PropertiesService counters ---
    const failCount      = parseInt(sp.getProperty('DAILY_FAIL_COUNT') || '0', 10);
    const lastFailDetail = sp.getProperty('LAST_FAIL_DETAIL') || 'None';
    // __41_: the escalation engine line is judged, not just printed (amber over 5 min, red over 10 min).
    const _eng = _engineAge_(now);
    let lastTriggerStr;
    if (_eng.level === 'NEVER') {
        lastTriggerStr = '<strong style="color:#c0392b">Never recorded — is the 1-minute trigger set up?</strong>';
    } else {
        const _engColour = _eng.level === 'OK' ? '#27ae60' : _eng.level === 'WARN' ? '#e67e22' : '#c0392b';
        lastTriggerStr = fmtTime(_eng.time) + ' <strong style="color:' + _engColour + '">(' + _jobAgeText_(_eng.ageMin / 60) + ' ago' +
                         (_eng.level === 'STALE' ? ' - ESCALATION MAY HAVE STOPPED' : '') + ')</strong>';
    }

    // __41_: Background Jobs table. This job shows only if its previous run failed or went stale (an email
    // arriving at all is the proof it ran).
    const _jobList = _jobStatuses_(now).filter(j => j.fn !== 'sendHealthEmail' || j.status === 'FAILED' || j.status === 'STALE');
    const _jobBad  = _jobList.filter(j => j.status === 'STALE' || j.status === 'FAILED' || j.status === 'NEVER');
    const _jobColour = { OK: '#27ae60', WAITING: '#888', STALE: '#c0392b', FAILED: '#c0392b', NEVER: '#c0392b' };
    const _jobRowsHtml = _jobList.map(j =>
        '<tr><td style="padding:8px 12px;border-top:1px solid #eee;vertical-align:top">' + _escHtml(j.label) +
        '<br><em style="font-size:11px;color:#888">' + _escHtml(j.every) + '</em></td>' +
        '<td style="padding:8px 12px;border-top:1px solid #eee;vertical-align:top"><strong style="color:' + _jobColour[j.status] + '">' + j.status + '</strong></td>' +
        '<td style="padding:8px 12px;border-top:1px solid #eee;font-size:13px">' + _escHtml(_jobDescribe_(j, tz)) + '</td></tr>').join('');
    const _jobSectionHtml =
        '<h3 style="margin:20px 0 12px;font-size:15px;color:#1e3a5f">Background Jobs</h3>' +
        '<table style="border-collapse:collapse;width:100%;background:#fff;border-radius:4px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)">' +
        '<tr style="background:#e8edf3"><th style="text-align:left;padding:10px 12px;font-size:13px">Job</th><th style="text-align:left;padding:10px 12px;font-size:13px">Status</th><th style="text-align:left;padding:10px 12px;font-size:13px">Detail</th></tr>' +
        _jobRowsHtml + '</table>' +
        (_jobBad.length > 0
            ? '<div style="background:#fdf3f3;border-left:4px solid #c0392b;padding:12px 16px;margin-top:12px;border-radius:0 4px 4px 0"><strong style="color:#c0392b">&#9888; ' +
              _jobBad.length + ' background job(s) need attention.</strong> Alerts to contacts are not affected by these jobs, but something that should be running is not. Check Apps Script &gt; Triggers and Executions.</div>'
            : '');
    const _healthProblems = _jobBad.length > 0 || _eng.level === 'STALE' || _eng.level === 'NEVER';
    const _svc = _svcHealth_(now, failCount);   // __69_ (S177-T2, S176): "Outside services" - never throws

    // --- 3. Build HTML email ---
    const statusColour = (val, bad) => `color:${val > 0 && bad ? '#c0392b' : val > 0 ? '#e67e22' : '#27ae60'}`;

    const stalledRows = stalledVisits.length === 0
        ? '<tr><td colspan="4" style="color:#27ae60;padding:8px 12px">None — all visits closed within 24 hours ✓</td></tr>'
        : stalledVisits.map(v =>
            `<tr>
               <td style="padding:8px 12px">${v.worker}</td>
               <td style="padding:8px 12px">${v.since}</td>
               <td style="padding:8px 12px">${v.status}</td>
               <td style="padding:8px 12px">${v.location}</td>
             </tr>`
          ).join('');

    const html = `
<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;color:#1a1a1a">
  <div style="background:#1e3a5f;padding:20px 24px;border-radius:6px 6px 0 0">
    <h2 style="margin:0;color:#fff;font-size:18px">🛡️ OTG Daily Health Report — ${CONFIG.ORG_NAME}</h2>
    <p style="margin:4px 0 0;color:#adc8e8;font-size:13px">Generated ${fmtTime(now)}</p>
  </div>

  <div style="background:#f4f6f9;padding:20px 24px">

    <h3 style="margin:0 0 12px;font-size:15px;color:#1e3a5f">Last 24 Hours — Activity Summary</h3>
    <table style="border-collapse:collapse;width:100%;background:#fff;border-radius:4px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)">
      <tr style="background:#e8edf3">
        <th style="text-align:left;padding:10px 12px;font-size:13px">Metric</th>
        <th style="text-align:left;padding:10px 12px;font-size:13px">Value</th>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Worker visits logged</td>
        <td style="padding:10px 12px;border-top:1px solid #eee"><strong>${visitCount}</strong></td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Escalation alerts dispatched</td>
        <td style="padding:10px 12px;border-top:1px solid #eee"><strong style="${statusColour(escalationCount, false)}">${escalationCount}</strong></td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Failed alert emails <em style="font-size:11px;color:#888">(since last report)</em></td>
        <td style="padding:10px 12px;border-top:1px solid #eee"><strong style="${statusColour(failCount, true)}">${failCount}</strong>
          ${failCount > 0 ? `<br><span style="font-size:11px;color:#888">Last: ${lastFailDetail}</span>` : ''}
        </td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Escalation engine last ran</td>
        <td style="padding:10px 12px;border-top:1px solid #eee">${lastTriggerStr}</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Worker phone reminders <em style="font-size:11px;color:#888">(Settings tab)</em></td>
        <td style="padding:10px 12px;border-top:1px solid #eee">${_warnHealthHtml_()}</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Welfare checks <em style="font-size:11px;color:#888">(Settings tab)</em></td>
        <td style="padding:10px 12px;border-top:1px solid #eee">${_welfareHealthHtml_()}</td>
      </tr>
      <tr>
        <td style="padding:10px 12px;border-top:1px solid #eee">Audit trail <em style="font-size:11px;color:#888">(Settings tab)</em></td>
        <td style="padding:10px 12px;border-top:1px solid #eee">${_auditTrimHtml_(trim)}</td>
      </tr>
    </table>

    ${_svc.html}

    ${_jobSectionHtml}

    <h3 style="margin:20px 0 12px;font-size:15px;color:#1e3a5f">Open Visits Older Than 24 Hours <em style="font-weight:normal;font-size:13px;color:#888">(likely missed departures)</em></h3>
    <table style="border-collapse:collapse;width:100%;background:#fff;border-radius:4px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)">
      <tr style="background:#e8edf3">
        <th style="text-align:left;padding:10px 12px;font-size:13px">Worker</th>
        <th style="text-align:left;padding:10px 12px;font-size:13px">Open Since</th>
        <th style="text-align:left;padding:10px 12px;font-size:13px">Last Status</th>
        <th style="text-align:left;padding:10px 12px;font-size:13px">Location</th>
      </tr>
      ${stalledRows}
    </table>

    ${failCount > 0 ? `
    <div style="background:#fdf3f3;border-left:4px solid #c0392b;padding:12px 16px;margin-top:16px;border-radius:0 4px 4px 0">
      <strong style="color:#c0392b">⚠ Alert email failures detected.</strong>
      Check Apps Script &gt; Executions log for full stack traces.
    </div>` : ''}

    ${sp.getProperty('LAST_DUE_PARSE_ERROR') ? `
    <div style="background:#fdf3f3;border-left:4px solid #c0392b;padding:12px 16px;margin-top:16px;border-radius:0 4px 4px 0">
      <strong style="color:#c0392b">⚠ A visit had an unreadable due time and could NOT be escalated.</strong>
      Check column U of the Visits sheet. Last seen: ${sp.getProperty('LAST_DUE_PARSE_ERROR')}
    </div>` : ''}

    ${sp.getProperty('ARCHIVE_FAILED') ? `
    <div style="background:#fdf3f3;border-left:4px solid #c0392b;padding:12px 16px;margin-top:16px;border-radius:0 4px 4px 0">
      <strong style="color:#c0392b">\u26a0 The monthly archive of old Visits rows did not run.</strong>
      Alerts are not affected; old rows stay in Visits until it runs. Last seen: ${sp.getProperty('ARCHIVE_FAILED')}
    </div>` : ''}

    ${stalledVisits.length > 0 ? `
    <div style="background:#fef9ec;border-left:4px solid #e67e22;padding:12px 16px;margin-top:16px;border-radius:0 4px 4px 0">
      <strong style="color:#e67e22">⚠ ${stalledVisits.length} worker(s) have open visits older than 24 hours.</strong>
      These may represent missed departures or a visit the worker forgot to close. Follow up manually.
    </div>` : ''}

  </div>
  <div style="background:#e8edf3;padding:10px 24px;border-radius:0 0 6px 6px;font-size:11px;color:#888">
    OTG AppSuite ${CONFIG.VERSION} (${TEMPLATE_BUILD}) — this report was sent by <em>sendHealthEmail()</em>. To unsubscribe, remove the daily trigger from Apps Script.
  </div>
</div>`;

    // --- 4. Send ---
    const recipient = (CONFIG.HEALTH_EMAIL && CONFIG.HEALTH_EMAIL.includes('@'))
        ? CONFIG.HEALTH_EMAIL
        : Session.getEffectiveUser().getEmail();

    const subject = `${stalledVisits.length > 0 || failCount > 0 || _healthProblems || _svc.bad ? '⚠️' : '✅'} OTG Health Report — ${CONFIG.ORG_NAME} — ${Utilities.formatDate(now, tz, "dd MMM yyyy")}`;

    _svcPrune_(now);   // __70_ (S185R1-F1): before the send (as the Audit trim, R62) - a failed email must not stop the tidy-up. Over 48 h only.
    MailApp.sendEmail({ to: recipient, subject: subject, htmlBody: html });

    // --- 5. Reset daily fail counter now that it's been reported ---
    sp.setProperty('DAILY_FAIL_COUNT', '0');
    sp.deleteProperty('LAST_FAIL_DETAIL');
    sp.deleteProperty('LAST_DUE_PARSE_ERROR'); // A12: reported - clear until it recurs
    sp.deleteProperty('ARCHIVE_FAILED'); // __39_: reported - clear until it recurs
    // __50_ (R62): the Audit trim now runs before the email (sendHealthEmail), as its own step.

    console.log(`Health email sent to ${recipient}. Visits: ${visitCount}, Escalations: ${escalationCount}, Fails: ${failCount}, Stalled: ${stalledVisits.length}`);
}

/**
 * SYSTEM DIAGNOSTICS
 * Checks all integrations, configuration, sheets, and triggers.
 * Run from: OTG Admin menu → Run System Diagnostics, or manually in the Apps Script editor.
 * Output: Logger (visible in editor) + HTML email to the configured health email address.
 *
 * ntfy test: posts to a derived diagnostics topic — subscribe to it once in the ntfy app
 * to verify push delivery end-to-end. Topic format: [org-slug]-otg-diag
 */

// ==========================================
// SITE GPS GEOCODING
// ==========================================

/**
 * Geocodes site addresses from the Sites sheet and stores resolved coordinates
 * in column M ("Site GPS") for use by the monitor dashboard map.
 *
 * - Skips rows that already have a value in column M (including "FAILED").
 * - Writes "lat,lng" on success, "FAILED" if Nominatim cannot resolve the address.
 * - Sleeps 1.1 seconds between calls to respect Nominatim's rate limit policy.
 * - Creates the "Site GPS" column header in row 1 if absent.
 * - Safe to run repeatedly — only processes unresolved rows.
 *
 * Triggered: weekly time-based trigger (recommended: Sunday early morning).
 * Can also be run manually from OTG Admin → Geocode Site Locations,
 * or is called automatically at the start of runDiagnostics().
 *
 * Returns a summary object { attempted, resolved, failed, skipped } for use
 * by runDiagnostics().
 */
function geocodeSiteLocations() {
    return _jobRun_('geocodeSiteLocations', _geocodeSiteLocationsImpl_, function (r) {
        return r ? (r.attempted + ' attempted, ' + r.resolved + ' resolved, ' + r.failed + ' failed') : '';
    });
}

function _geocodeSiteLocationsImpl_() {
    const ss         = SpreadsheetApp.getActiveSpreadsheet();
    const siteSheet  = ss.getSheetByName('Sites');
    const summary    = { attempted: 0, resolved: 0, failed: 0, skipped: 0 };

    if (!siteSheet || siteSheet.getLastRow() < 2) return summary;

    const lastRow   = siteSheet.getLastRow();
    const lastCol   = Math.max(siteSheet.getLastColumn(), 13); // ensure we read at least col M
    const allData   = siteSheet.getRange(1, 1, lastRow, lastCol).getValues();

    // ── Ensure column M header exists ─────────────────────────────────────
    const GPS_COL   = 13; // 1-based column M
    const GPS_IDX   = 12; // 0-based index
    if (!allData[0][GPS_IDX] || allData[0][GPS_IDX].toString().trim() === '') {
        siteSheet.getRange(1, GPS_COL).setValue('Site GPS');
    }

    // ── Process each site row ─────────────────────────────────────────────
    // Sites sheet: A=Assigned To, B=Template, C=Company, D=Site Name, E=Address
    const ADDRESS_IDX = 4; // 0-based column E

    for (let i = 1; i < allData.length; i++) {
        const existing = allData[i][GPS_IDX] ? allData[i][GPS_IDX].toString().trim() : '';
        if (existing !== '') {
            // Already resolved or previously failed — skip
            summary.skipped++;
            continue;
        }

        const address = allData[i][ADDRESS_IDX] ? allData[i][ADDRESS_IDX].toString().trim() : '';
        if (!address) {
            // No address to geocode
            summary.skipped++;
            continue;
        }

        summary.attempted++;

        try {
            const url  = 'https://nominatim.openstreetmap.org/search?q=' +
                         encodeURIComponent(address) +
                         '&format=json&limit=1';
            const resp = UrlFetchApp.fetch(url, {
                method:            'get',
                muteHttpExceptions: true,
                headers:           { 'User-Agent': 'OTG-AppSuite/1.0 (lone-worker-safety)' }
            });

            if (resp.getResponseCode() === 200) {
                const data = JSON.parse(resp.getContentText());
                if (data && data.length > 0) {
                    const coords = parseFloat(data[0].lat).toFixed(6) + ',' +
                                   parseFloat(data[0].lon).toFixed(6);
                    siteSheet.getRange(i + 1, GPS_COL).setValue(coords);
                    summary.resolved++;
                    Logger.log('[geocodeSiteLocations] Resolved "' + address + '" → ' + coords);
                } else {
                    siteSheet.getRange(i + 1, GPS_COL).setValue('FAILED');
                    summary.failed++;
                    Logger.log('[geocodeSiteLocations] No result for "' + address + '" — wrote FAILED');
                }
            } else {
                siteSheet.getRange(i + 1, GPS_COL).setValue('FAILED');
                summary.failed++;
                Logger.log('[geocodeSiteLocations] HTTP ' + resp.getResponseCode() +
                           ' for "' + address + '" — wrote FAILED');
            }
        } catch (e) {
            siteSheet.getRange(i + 1, GPS_COL).setValue('FAILED');
            summary.failed++;
            Logger.log('[geocodeSiteLocations] Exception for "' + address + '": ' + e.toString());
        }

        // Respect Nominatim's 1 request/second rate limit
        if (i < allData.length - 1) Utilities.sleep(1100);
    }

    Logger.log('[geocodeSiteLocations] Done — attempted: ' + summary.attempted +
               ', resolved: ' + summary.resolved +
               ', failed: ' + summary.failed +
               ', skipped (already set): ' + summary.skipped);
    return summary;
}

function runDiagnostics() {
    const results = [];
    const tz  = CONFIG.TIMEZONE || 'UTC';
    const now = new Date();

    // ── 0. GEOCODE SITE LOCATIONS (run first so the Sites check below is current) ──
    Logger.log('── GEOCODING SITE LOCATIONS ──');
    const _geocodeSummary = geocodeSiteLocations();

    // ── Helper — record a result and log it immediately ───────────────────
    const check = (category, name, status, detail) => {
        results.push({ category, name, status, detail });
        const icon = { PASS: '✅', WARN: '⚠️', FAIL: '❌', SKIP: '⏭️' }[status] || '?';
        Logger.log(`${icon} [${category}] ${name}: ${detail}`);
    };

    // ── 1. CONFIG INJECTION ───────────────────────────────────────────────
    Logger.log('── CONFIG INJECTION ──');
    const uninjected = Object.keys(CONFIG).filter(k => String(CONFIG[k]).includes('%%'));
    if (uninjected.length === 0) {
        check('Config', 'Variable injection', 'PASS', 'All CONFIG variables are correctly injected.');
    } else {
        check('Config', 'Variable injection', 'FAIL',
            'Un-injected placeholders found: ' + uninjected.join(', ') +
            '. Re-deploy from the Factory or set these values manually.');
    }

    // __41_: which template file is this? CONFIG.VERSION is injected by the Factory and can differ.
    check('Config', 'Template build', 'PASS', TEMPLATE_BUILD + ' (Factory version ' + CONFIG.VERSION + ').');

    // ── 2. REQUIRED SHEETS ────────────────────────────────────────────────
    Logger.log('── SHEETS ──');
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ['Staff', 'Visits', 'Sites', 'Templates'].forEach(name => {
        try {
            const s = ss.getSheetByName(name);
            if (s) {
                check('Sheets', '"' + name + '" exists', 'PASS',
                    'Found. Rows: ' + Math.max(0, s.getLastRow() - 1) + ' (excluding header).');
            } else {
                check('Sheets', '"' + name + '" exists', 'FAIL',
                    'Sheet not found. ' + (name === 'Visits'
                        ? 'Will be created automatically on first worker post.'
                        : 'Must be created manually before workers can use the system.'));
            }
        } catch(e) { check('Sheets', '"' + name + '" exists', 'FAIL', e.toString()); }
    });

    // Staff: at least one active worker
    try {
        const staffSheet = ss.getSheetByName('Staff');
        if (staffSheet && staffSheet.getLastRow() > 1) {
            const staffData = staffSheet.getDataRange().getValues();
            const active = staffData.slice(1).filter(r =>
                (r[0] || '').toString().trim() &&
                (r[2] || '').toString().trim().toLowerCase() !== 'inactive'
            );
            check('Sheets', 'Staff — Active workers', active.length > 0 ? 'PASS' : 'WARN',
                active.length > 0
                    ? active.length + ' active worker(s) found.'
                    : 'No active workers found. Workers with Status = "Inactive" cannot sync.');
        }
    } catch(e) { check('Sheets', 'Staff — Active workers', 'FAIL', e.toString()); }

    // ── Sites GPS — check for FAILED geocode entries ───────────────────────
    try {
        const siteSheet = ss.getSheetByName('Sites');
        if (siteSheet && siteSheet.getLastRow() > 1) {
            const sData     = siteSheet.getRange(2, 1, siteSheet.getLastRow() - 1, 13).getValues();
            const failedSites = sData
                .filter(r => (r[12] || '').toString().trim() === 'FAILED' && (r[3] || '').toString().trim())
                .map(r => r[3].toString().trim());  // column D = Site Name
            const missSites = sData
                .filter(r => (r[12] || '').toString().trim() === '' && (r[3] || '').toString().trim() && (r[4] || '').toString().trim())
                .map(r => r[3].toString().trim());

            if (failedSites.length > 0) {
                check('Sites', 'GPS geocoding', 'WARN',
                    failedSites.length + ' site(s) could not be geocoded — address may be incorrect or too vague. ' +
                    'Check address details in the Sites sheet for: ' + failedSites.join(', ') + '. ' +
                    'Clear the "FAILED" value in column M to retry on the next geocode run.');
            } else if (missSites.length > 0) {
                check('Sites', 'GPS geocoding', 'WARN',
                    missSites.length + ' site(s) have no GPS coordinates yet. ' +
                    'Run OTG Admin → Geocode Site Locations to resolve them now, ' +
                    'or they will be resolved on the next weekly trigger run.');
            } else if (_geocodeSummary.resolved > 0) {
                check('Sites', 'GPS geocoding', 'PASS',
                    'All sites geocoded. ' + _geocodeSummary.resolved + ' new coordinate(s) resolved this run.');
            } else {
                check('Sites', 'GPS geocoding', 'PASS',
                    'All sites with addresses have stored GPS coordinates.');
            }
        }
    } catch(e) { check('Sites', 'GPS geocoding', 'FAIL', e.toString()); }

    // ── 3. PHOTOS FOLDER ──────────────────────────────────────────────────
    Logger.log('── PHOTOS FOLDER ──');
    const folderId = CONFIG.PHOTOS_FOLDER_ID;
    if (!folderId || folderId.includes('%%') || folderId.length < 10) {
        check('Storage', 'Photos folder', 'WARN',
            'PHOTOS_FOLDER_ID not configured. Visit report photos will not be saved to Drive.');
    } else {
        try {
            const folder = DriveApp.getFolderById(folderId);
            const testFile = folder.createFile(
                '_otg_diag_test.txt',
                'OTG diagnostic write test — safe to delete.',
                MimeType.PLAIN_TEXT
            );
            testFile.setTrashed(true);
            check('Storage', 'Photos folder', 'PASS',
                'Accessible and writable. Folder name: "' + folder.getName() + '".');
        } catch(e) {
            check('Storage', 'Photos folder', 'FAIL',
                'Folder inaccessible or not writable: ' + e.toString());
        }
    }

    // ── 4. MAILAPP QUOTA ──────────────────────────────────────────────────
    Logger.log('── EMAIL ──');
    try {
        const quota = MailApp.getRemainingDailyQuota();
        const status = quota > 50 ? 'PASS' : quota > 10 ? 'WARN' : 'FAIL';
        check('Email', 'Daily send quota', status,
            quota + ' emails remaining today. ' +
            '(Free Google accounts: 100/day; Workspace accounts: 1,500/day.) ' +
            (quota <= 10 ? 'Critically low — alarm emails may not send.' : ''));
    } catch(e) { check('Email', 'Daily send quota', 'FAIL', e.toString()); }

    // ── 5. SMS PROVIDER ───────────────────────────────────────────────────
    Logger.log('── SMS PROVIDER ──');
    const smsProvider = (CONFIG.SMS_PROVIDER || '').toLowerCase().trim();
    if (!smsProvider || smsProvider === 'none' || smsProvider.includes('%%')) {
        check('SMS', 'Provider', 'SKIP', 'SMS_PROVIDER not configured. SMS notifications are disabled.');
    } else if (smsProvider === 'twilio') {
        const sid = CONFIG.TWILIO_ACCOUNT_SID;
        if (!sid || sid.includes('%%')) {
            check('SMS', 'Twilio', 'FAIL', 'TWILIO_ACCOUNT_SID not configured.');
        } else {
            try {
                const resp = UrlFetchApp.fetch(
                    'https://api.twilio.com/2010-04-01/Accounts/' + sid + '.json',
                    { method: 'get',
                      headers: { Authorization: 'Basic ' + Utilities.base64Encode(sid + ':' + CONFIG.TWILIO_AUTH_TOKEN) },
                      muteHttpExceptions: true }
                );
                const code = resp.getResponseCode();
                const parsed = JSON.parse(resp.getContentText());
                if (code === 200) {
                    check('SMS', 'Twilio', 'PASS',
                        'Account verified. Status: ' + parsed.status + '. From number: ' + CONFIG.TWILIO_FROM);
                } else {
                    check('SMS', 'Twilio', 'FAIL',
                        'HTTP ' + code + ': ' + (parsed.message || resp.getContentText().substring(0, 200)));
                }
            } catch(e) { check('SMS', 'Twilio', 'FAIL', 'Request failed: ' + e.toString()); }
        }
    } else if (smsProvider === 'burst') {
        const key = CONFIG.BURST_API_KEY;
        if (!key || key.includes('%%')) {
            check('SMS', 'Kudosity', 'FAIL', 'BURST_API_KEY not configured.');
        } else {
            try {
                const resp = UrlFetchApp.fetch('https://api.transmitsms.com/get-balance.json', {
                    method: 'get',
                    headers: { Authorization: 'Basic ' + Utilities.base64Encode(key + ':' + CONFIG.BURST_API_SECRET) },
                    muteHttpExceptions: true
                });
                const code = resp.getResponseCode();
                const parsed = JSON.parse(resp.getContentText());
                if (code === 200 && parsed.balance !== undefined) {
                    const bal = parsed.balance;
                    const status = bal > 1 ? 'PASS' : bal > 0 ? 'WARN' : 'FAIL';
                    check('SMS', 'Kudosity', status,
                        'Account verified. Balance: $' + bal +
                        (bal === 0 ? ' Top-up required — SMS will fail until credits are purchased.' : '') +
                        (bal > 0 && bal <= 1 ? ' Running low — consider topping up.' : '') +
                        '. From: ' + CONFIG.BURST_FROM);
                } else {
                    check('SMS', 'Kudosity', 'FAIL',
                        'HTTP ' + code + ': ' + resp.getContentText().substring(0, 200));
                }
            } catch(e) { check('SMS', 'Burst SMS', 'FAIL', 'Request failed: ' + e.toString()); }
        }
    } else if (smsProvider === 'textbelt') {
        const textbeltKey = CONFIG.TEXTBELT_API_KEY;
        if (!textbeltKey || textbeltKey.includes('%%') || textbeltKey.length < 5) {
            check('SMS', 'Textbelt', 'FAIL', 'TEXTBELT_API_KEY not configured.');
        } else {
            try {
                const resp = UrlFetchApp.fetch(
                    'https://textbelt.com/quota/' + encodeURIComponent(textbeltKey),
                    { method: 'get', muteHttpExceptions: true }
                );
                const code = resp.getResponseCode();
                const body = JSON.parse(resp.getContentText());
                if (code === 200 && body.success) {
                    const remaining = body.quotaRemaining;
                    const status = remaining > 10 ? 'PASS' : remaining > 0 ? 'WARN' : 'FAIL';
                    check('SMS', 'Textbelt quota', status,
                        'Key valid. Credits remaining: ' + remaining + '.' +
                        (remaining === 0 ? ' Top-up required — SMS will fail until credits are purchased.' : '') +
                        (remaining <= 10 && remaining > 0 ? ' Running low — consider topping up.' : ''));
                } else {
                    check('SMS', 'Textbelt quota', 'FAIL',
                        'Unexpected response (HTTP ' + code + '): ' +
                        resp.getContentText().substring(0, 200));
                }
            } catch(e) { check('SMS', 'Textbelt quota', 'FAIL', 'Request failed: ' + e.toString()); }
        }
    } else {
        check('SMS', 'Provider', 'FAIL', 'Unknown SMS_PROVIDER value: "' + smsProvider + '". Expected: twilio, burst, or textbelt.');
    }

    // ── 6. NTFY PUSH ──────────────────────────────────────────────────────
    Logger.log('── NTFY PUSH ──');
    const orgSlug = (CONFIG.ORG_NAME || 'otg')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .substring(0, 24);
    const diagTopic = orgSlug + '-otg-diag';
    const _ntfyProxyConfigured = (CONFIG.NTFY_PROXY_URL && !CONFIG.NTFY_PROXY_URL.includes('%%'));
    const ntfyServer = _ntfyProxyConfigured
        ? CONFIG.NTFY_PROXY_URL.replace(/\/$/, '')
        : (CONFIG.NTFY_SERVER && !CONFIG.NTFY_SERVER.includes('%%'))
            ? CONFIG.NTFY_SERVER.replace(/\/$/, '')
            : 'https://ntfy.sh';
    const ntfyRouteLabel = _ntfyProxyConfigured
        ? 'via proxy (' + ntfyServer + ')'
        : 'on ' + ntfyServer;
    // Route through _sendNtfy() so the proxy is used when configured — the same
    // path that real alerts take. Previous versions called UrlFetchApp.fetch() directly,
    // bypassing the proxy and giving a misleading result.
    const ntfyResult = _sendNtfy(
        diagTopic,
        '🔧 OTG Diagnostics Test',
        'OTG system diagnostic ran at ' +
            _ampm_(Utilities.formatDate(now, tz, 'dd MMM yyyy, h:mm a z')) +   // __47_ (R46)
            '. If you received this, ntfy push notifications are working correctly.' +
            ' Topic: ' + diagTopic,
        'default',
        'test_tube'
    );
    if (ntfyResult && ntfyResult.ok) {
        check('ntfy Push', 'Diagnostic send', 'PASS',
            'Message posted to topic "' + diagTopic + '" (HTTP ' + ntfyResult.code + ')' +
            (ntfyResult.via === 'proxy' ? ' via proxy' : ' direct') +
            '. Subscribe to this topic in the ntfy app to confirm end-to-end delivery.');
    } else if (ntfyResult && ntfyResult.code) {
        check('ntfy Push', 'Diagnostic send', 'FAIL',
            'Server returned HTTP ' + ntfyResult.code +
            (ntfyResult.via === 'proxy' ? ' (via proxy)' : ' (direct)') + '.');
    } else {
        check('ntfy Push', 'Diagnostic send', 'FAIL',
            'Request failed' + (ntfyResult && ntfyResult.via === 'proxy' ? ' (via proxy)' : '') +
            ': ' + (ntfyResult && ntfyResult.error ? ntfyResult.error : 'unknown error'));
    }

    // ── 7. HEALTHCHECKS.IO ────────────────────────────────────────────────
    Logger.log('── HEALTHCHECKS.IO ──');
    const hcUrl = CONFIG.HEALTHCHECK_URL;
    if (!hcUrl || hcUrl.includes('%%') || hcUrl.length < 10) {
        check('Dead-Man Switch', 'Healthchecks.io', 'SKIP',
            'HEALTHCHECK_URL not configured. Dead-man switch monitoring is disabled. ' +
            'Register a check at healthchecks.io and paste the ping URL into the Factory.');
    } else {
        try {
            const resp = UrlFetchApp.fetch(hcUrl, { method: 'get', muteHttpExceptions: true });
            const code = resp.getResponseCode();
            if (code === 200) {
                check('Dead-Man Switch', 'Healthchecks.io ping', 'PASS',
                    'Ping accepted (HTTP 200). This proves only that the URL is valid. The real test is that the Healthchecks dashboard shows a ping every minute.');
            } else {
                check('Dead-Man Switch', 'Healthchecks.io ping', 'WARN',
                    'Unexpected HTTP ' + code + '. Verify the ping URL is correct in CONFIG.');
            }
        } catch(e) {
            check('Dead-Man Switch', 'Healthchecks.io ping', 'FAIL', 'Request failed: ' + e.toString());
        }
    }

    // ── 8. GEMINI API ─────────────────────────────────────────────────────
    Logger.log('── GEMINI API ──');
    const geminiKey = CONFIG.GEMINI_API_KEY;
    if (!geminiKey || geminiKey.includes('%%') || geminiKey.length < 10) {
        check('AI Scribe', 'Gemini API key', 'SKIP',
            'GEMINI_API_KEY not configured. Smart Scribe (AI visit note polishing) is disabled.');
    } else {
        try {
            // __69_ (S180-5, R14): the same chooser and 404 fallback the AI Scribe uses; the model chosen and why is shown.
            const _ch = _geminiChoose_(geminiKey, false, true);   // __70_ (S185R2-N4b): Diagnostics does not re-save the 6-hour model memory
            const _cand = (_ch.candidates && _ch.candidates.length) ? ' (candidates: ' + _ch.candidates.slice(0, 8).join(', ') + ')' : '';
            if (!_ch.model) {
                check('AI Scribe', 'Gemini API key', 'FAIL',
                    'Could not choose a Gemini model: ' + _ch.why + '. The key may be invalid, or the Generative Language API is not enabled for this project.');
            } else {
                const _g = _geminiGenerate_(geminiKey, 'Reply with the single word: OK', { model: _ch.model });
                const _used = _g.model || _ch.model;
                const _chosen = ' Model chosen: ' + _used + _cand + (_g.tried && _g.tried.length > 1 ? ' - ' + _g.tried[0] + ' was refused (HTTP 404), ' +
                    (_g.ok ? 'so the next one was used' : 'and the next one (' + _g.tried[1] + ') also failed') : '') + '.';   // __70_ (S185R2-N4a)
                if (_g.ok) {
                    check('AI Scribe', 'Gemini API key', 'PASS', 'Key valid.' + _chosen + ' The AI summary runs only for forms with Yes in Templates column AJ.');
                } else if (_g.code === 403) {
                    check('AI Scribe', 'Gemini API key', 'FAIL',
                        'HTTP 403 — key invalid, or Generative Language API not enabled for this Google Cloud project.' + _chosen);
                } else if (_g.code === 429) {
                    check('AI Scribe', 'Gemini API key', 'WARN',
                        'HTTP 429 — rate limit hit during diagnostic. Key is likely valid but quota is exhausted.' + _chosen);
                } else {
                    check('AI Scribe', 'Gemini API key', 'WARN',
                        (_g.code ? 'HTTP ' + _g.code + ': ' + String(_g.body || '').substring(0, 200) : String(_g.why || 'no answer')) + _chosen);
                }
            }
        } catch(e) { check('AI Scribe', 'Gemini API key', 'FAIL', 'Request failed: ' + e.toString()); }
    }

    // ── 9. ORS ROUTING API ────────────────────────────────────────────────
    Logger.log('── ORS ROUTING API ──');
    const orsKey = CONFIG.ORS_API_KEY;
    if (!orsKey || orsKey.includes('%%') || orsKey.length < 10) {
        check('Routing', 'ORS API key', 'SKIP',
            'ORS_API_KEY not configured. Road-distance calculations are disabled.');
    } else {
        try {
            // Minimal geocode call — no directions quota consumed
            const resp = UrlFetchApp.fetch(
                'https://api.heigit.org/pelias/v1/search?api_key=' + orsKey +
                '&text=Wellington+New+Zealand&size=1',
                { method: 'get', muteHttpExceptions: true }
            );
            const code = resp.getResponseCode();
            if (code === 200) {
                const v = getOrsVersion_(orsKey);
                const vNote = v ? ' Directions API: ' + v + '.' : ' Note: could not resolve directions API version.';
                check('Routing', 'ORS API key', 'PASS', 'Key valid — API is responding.' + vNote);
            } else if (code === 403) {
                check('Routing', 'ORS API key', 'FAIL',
                    'HTTP 403 — key invalid or daily quota exhausted.');
            } else if (code === 429) {
                check('Routing', 'ORS API key', 'WARN',
                    'HTTP 429 — rate limited during diagnostic. Key is likely valid.');
            } else {
                check('Routing', 'ORS API key', 'WARN',
                    'HTTP ' + code + ': ' + resp.getContentText().substring(0, 200));
            }
        } catch(e) { check('Routing', 'ORS API key', 'FAIL', 'Request failed: ' + e.toString()); }
    }

    // ── 9b. TRIP TRAIL ROAD REQUEST AND WHAT3WORDS (__69_, S177-T3) ───────
    Logger.log('── TRIP TRAIL AND WHAT3WORDS ──');
    if (orsKey && !orsKey.includes('%%') && orsKey.length >= 10) {
        try {
            const _v9 = getOrsVersion_(orsKey);
            if (!_v9) {
                check('Routing', 'Trip trail request', 'FAIL', 'No directions API version answered, so the trail request a trip sends could not be made.');
            } else {
                const _t9 = _orsTrailFetch_(_v9, [[174.776, -41.286], [174.7765, -41.2865], [174.777, -41.287]], true);
                if (_t9.km !== undefined) check('Routing', 'Trip trail request', 'PASS', 'The trail request a trip sends (strict, three fixed points in Wellington) answered ' + _t9.km + ' km.');
                else check('Routing', 'Trip trail request', 'FAIL', 'The trail request a trip sends was refused: ' + _t9.err + '. Trips fall back to the start-to-end route or straight lines.');
            }
        } catch (e) { check('Routing', 'Trip trail request', 'FAIL', 'Request failed: ' + e.toString()); }
    }
    if (_w3wKey_()) {
        try {
            const _w9 = _w3wForPush_(-41.286, 174.776, 'diagnostics');
            if (_w9.words) check('what3words', 'Lookup through the push route', 'PASS', 'Answered ///' + _w9.words + ' (' + _w9.how + (_w9.how === 'cache' ? ' - from the 6-hour memory, not a fresh lookup' : ', ' + _w9.ms + ' ms') + ').');
            else if (_w9.how === 'no-proxy' || _w9.how === 'old-proxy') check('what3words', 'Lookup through the push route', 'WARN', 'No 3 words (' + _w9.how + ')' + (_w9.how === 'old-proxy' ? ' - upload proxy_ntfy__3_.php so the push can carry them.' : ' - no ntfy proxy is set, so the push cannot carry them.'));
            else check('what3words', 'Lookup through the push route', 'FAIL', 'No 3 words (' + _w9.how + ', ' + _w9.ms + ' ms). Alerts still go out without them.');
        } catch (e) { check('what3words', 'Lookup through the push route', 'FAIL', 'Request failed: ' + e.toString()); }
    } else {
        check('what3words', 'Lookup through the push route', 'SKIP', 'No what3words key - alerts go out without the 3 words.');
    }

    // ── 10. TRIGGERS ──────────────────────────────────────────────────────
    Logger.log('── TRIGGERS ──');
    const RECOMMENDED = [
        {
            fn:       'checkEngineWatch',
            label:    'Escalation engine watcher (__60_)',
            required: false,
            note:     'Emails and pushes the System Administrator if the escalation engine stops. The engine creates this ' +
                      'trigger by itself within an hour of its first run on backend __60_ - if it is still missing after that, ' +
                      'add it by hand: checkEngineWatch, time-driven, every 5 minutes.'
        },
        {
            fn:       'checkOverdueVisits',
            label:    'Escalation engine',
            required: true,
            note:     'REQUIRED — must run every 10 minutes or less. ' +
                      'Workers will NOT be escalated if this trigger is missing.'
        },
        {
            fn:       'sendHealthEmail',
            label:    'Daily health email',
            required: false,
            note:     'Recommended — run once daily for admin visibility of system health.'
        },
        {
            fn:       'archiveOldData',
            label:    'Visit archiver',
            required: false,
            note:     'Recommended — run monthly to keep the Visits sheet performant.'
        },
        {
            fn:       'geocodeSiteLocations',
            label:    'Site GPS geocoder',
            required: false,
            note:     'Recommended — run weekly to resolve site addresses to GPS coordinates for the monitor map. ' +
                      'Can also be triggered manually from OTG Admin → Geocode Site Locations.'
        }
    ];

    try {
        const triggers    = ScriptApp.getProjectTriggers();
        const installedFns = triggers.map(t => t.getHandlerFunction());

        if (triggers.length === 0) {
            check('Triggers', 'Installed triggers', 'FAIL',
                'No triggers found. The escalation engine will not run automatically — ' +
                'workers will NOT be monitored for overdue visits.');
        } else {
            triggers.forEach(t => {
                const isTimeBased = t.getTriggerSource() === ScriptApp.TriggerSource.CLOCK;
                const _hn = t.getHandlerFunction();
                // __41_: installed is not enough - the function it calls must exist (orphan trigger, e.g. generateStats).
                if (_fnExists_(_hn) === false) {
                    check('Triggers', '"' + _hn + '"', 'FAIL',
                        'Trigger is installed but the function "' + _hn + '" does not exist in this script, so it fails every time it fires. Delete this trigger (Triggers, three dots, Delete).');
                } else {
                    check('Triggers', '"' + _hn + '"', 'PASS',
                        (isTimeBased ? 'Time-based trigger installed.' : 'Trigger installed (source: ' + t.getTriggerSource() + ').'));
                }
            });
        }

        // Flag any recommended triggers that are missing
        RECOMMENDED.forEach(rec => {
            if (!installedFns.includes(rec.fn)) {
                check('Triggers', '"' + rec.fn + '" — ' + rec.label,
                    rec.required ? 'FAIL' : 'WARN',
                    'Not installed. ' + rec.note);
            }
        });

    } catch(e) {
        const msg = e.toString();
        if (msg.includes('Script') && (msg.includes('permission') || msg.includes('scope') || msg.includes('not have'))) {
            check('Triggers', 'Trigger inspection', 'WARN',
                'Permission denied reading project triggers. Run the script once from the Apps Script editor under your own account to grant the required OAuth scope, then re-run diagnostics.');
        } else {
            check('Triggers', 'Trigger inspection', 'FAIL',
                'Could not read project triggers: ' + msg);
        }
    }

    // ── 11. JOB HEARTBEATS (__41_) ────────────────────────────────────────
    Logger.log('── JOB HEARTBEATS ──');
    try {
        const _eng2 = _engineAge_(now);
        check('Triggers', 'Escalation engine last ran',
            _eng2.level === 'OK' ? 'PASS' : _eng2.level === 'WARN' ? 'WARN' : 'FAIL',
            _eng2.level === 'NEVER'
                ? 'No run has ever been recorded. The 1-minute checkOverdueVisits trigger is missing or has never completed.'
                : 'Last run ' + _jobAgeText_(_eng2.ageMin / 60) + ' ago' +
                  (_eng2.level === 'STALE' ? '. More than 10 minutes: escalation may have stopped. Check Triggers and Executions now.' : '.'));
        _jobStatuses_(now).forEach(j => {
            const st = j.status === 'OK' ? 'PASS' : j.status === 'WAITING' ? 'SKIP' : j.status === 'NEVER' ? 'WARN' : 'FAIL';
            check('Jobs', j.label + ' (' + j.every + ')', st, _jobDescribe_(j, tz));
        });
    } catch (e) { check('Jobs', 'Job heartbeats', 'WARN', 'Could not read job heartbeats: ' + e.toString()); }

    // ── SUMMARY ───────────────────────────────────────────────────────────
    const passCount = results.filter(r => r.status === 'PASS').length;
    const warnCount = results.filter(r => r.status === 'WARN').length;
    const failCount = results.filter(r => r.status === 'FAIL').length;
    const skipCount = results.filter(r => r.status === 'SKIP').length;

    Logger.log('── SUMMARY ──');
    Logger.log('✅ PASS: ' + passCount + '  ⚠️ WARN: ' + warnCount +
               '  ❌ FAIL: ' + failCount + '  ⏭️ SKIP (not configured): ' + skipCount);

    // ── BUILD EMAIL ───────────────────────────────────────────────────────
    const statusIcon  = s => ({ PASS: '✅', WARN: '⚠️', FAIL: '❌', SKIP: '⏭️' }[s] || '?');
    const statusColor = s => ({ PASS: '#27ae60', WARN: '#e67e22', FAIL: '#c0392b', SKIP: '#888' }[s]);
    const rowBg       = s => ({ PASS: '#f9fffa', WARN: '#fef9ec', FAIL: '#fdf3f3', SKIP: '#f8f8f8' }[s]);

    const tableRows = results.map(r =>
        '<tr style="background:' + rowBg(r.status) + ';border-top:1px solid #eee">' +
        '<td style="padding:8px 12px;font-size:12px;color:#666;white-space:nowrap">' + r.category + '</td>' +
        '<td style="padding:8px 12px;font-size:12px;font-weight:bold;white-space:nowrap">' + r.name + '</td>' +
        '<td style="padding:8px 12px;font-size:12px;font-weight:bold;color:' + statusColor(r.status) + ';white-space:nowrap">' + statusIcon(r.status) + ' ' + r.status + '</td>' +
        '<td style="padding:8px 12px;font-size:12px;color:#333">' + r.detail + '</td>' +
        '</tr>'
    ).join('');

    const overallStatus = failCount > 0 ? 'ISSUES FOUND' : warnCount > 0 ? 'WARNINGS' : 'ALL CLEAR';
    const overallIcon   = failCount > 0 ? '❌' : warnCount > 0 ? '⚠️' : '✅';
    const headerColour  = failCount > 0 ? '#c0392b' : warnCount > 0 ? '#c07d00' : '#1e3a5f';

    const html =
'<div style="font-family:Arial,sans-serif;max-width:760px;margin:0 auto;color:#1a1a1a">' +
'<div style="background:' + headerColour + ';padding:20px 24px;border-radius:6px 6px 0 0">' +
'<h2 style="margin:0;color:#fff;font-size:18px">🔧 OTG System Diagnostics — ' + CONFIG.ORG_NAME + '</h2>' +
'<p style="margin:6px 0 0;color:rgba(255,255,255,0.85);font-size:13px">' +
'Run ' + _ampm_(Utilities.formatDate(now, tz, 'dd MMM yyyy, h:mm a z')) +
' &nbsp;·&nbsp; ' + overallIcon + ' ' + overallStatus + '</p>' +
'</div>' +
'<div style="background:#f4f6f9;padding:20px 24px">' +
'<div style="background:#fff;border-radius:4px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)">' +
'<table style="border-collapse:collapse;width:100%">' +
'<tr style="background:#e8edf3">' +
'<th style="text-align:left;padding:10px 12px;font-size:12px;color:#555">Category</th>' +
'<th style="text-align:left;padding:10px 12px;font-size:12px;color:#555">Check</th>' +
'<th style="text-align:left;padding:10px 12px;font-size:12px;color:#555">Status</th>' +
'<th style="text-align:left;padding:10px 12px;font-size:12px;color:#555">Detail</th>' +
'</tr>' +
tableRows +
'<tr style="background:#e8edf3">' +
'<td colspan="4" style="padding:10px 12px;font-size:12px;color:#555">' +
'<strong>Summary:</strong> ' + passCount + ' passed &nbsp;·&nbsp; ' +
warnCount + ' warnings &nbsp;·&nbsp; ' +
failCount + ' failed &nbsp;·&nbsp; ' +
skipCount + ' skipped (not configured)' +
'</td></tr>' +
'</table></div>' +
'<p style="margin:14px 0 0;font-size:12px;color:#666">' +
'ℹ️ An ntfy test notification was posted to topic <strong>' + diagTopic + '</strong> ' + ntfyRouteLabel + '. ' +
'Subscribe to this topic in the ntfy app to verify push delivery end-to-end. ' +
'You only need to subscribe once.' +
'</p>' +
'</div>' +
'<div style="background:#e8edf3;padding:10px 24px;border-radius:0 0 6px 6px;font-size:11px;color:#888">' +
'OTG AppSuite ' + CONFIG.VERSION + ' — run <em>runDiagnostics()</em> from the OTG Admin menu or Apps Script editor at any time.' +
'</div></div>';

    const recipient = (CONFIG.HEALTH_EMAIL && CONFIG.HEALTH_EMAIL.includes('@'))
        ? CONFIG.HEALTH_EMAIL
        : Session.getEffectiveUser().getEmail();

    try {
        MailApp.sendEmail({
            to:       recipient,
            subject:  overallIcon + ' OTG Diagnostics — ' + overallStatus + ' — ' + CONFIG.ORG_NAME,
            htmlBody: html
        });
        Logger.log('Diagnostic email sent to: ' + recipient);
    } catch(e) {
        Logger.log('Could not send diagnostic email: ' + e.toString());
    }
}


function getDashboardData() {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Visits');
    if(!sheet) return {workers: []};
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return {workers: []};
    const startRow = Math.max(2, lastRow - 500);
    // __52_: A..Y as before, plus Z..AF when the sheet has them (Visit ID = AB, Last Heard = AF). Never wider than AF.
    const width = Math.max(25, Math.min(sheet.getLastColumn(), LAST_HEARD_COL));
    const data = sheet.getRange(startRow, 1, lastRow - startRow + 1, width).getValues();
    // __52_: only the columns the Monitor draws or phones (same key names as before). 0-based column index -> key.
    const COLS = [[0, 'Timestamp'], [2, 'Worker Name'], [3, 'Worker Phone Number'], [4, 'Emergency Contact Name'],
                  [5, 'Emergency Contact Number'], [6, 'Emergency Contact Email'], [7, 'Escalation Contact Name'],
                  [8, 'Escalation Contact Number'], [9, 'Escalation Contact Email'], [10, 'Alarm Status'], [11, 'Notes'],
                  [12, 'Location Name'], [13, 'Location Address'], [14, 'Last Known GPS'], [16, 'Battery Level'],
                  [20, 'Anticipated Departure Time']];
    // Phone number columns (indices 3, 5, 8) must be coerced to strings.
    // Google Sheets getValues() returns numeric cells as JS numbers, silently
    // dropping any leading zero (e.g. 021234567 → 21234567). Stringifying here
    // ensures the JSON payload preserves the raw digit sequence so the monitor
    // can recover the correct local format.
    const PHONE_INDICES = new Set([3, 5, 8]);

    // ── Stored site positions (Sites col M), matched like _siteCoords_: bare Site Name (col D) and "Company - Site" ──
    // The first Sites row that has a name as one of its keys decides it, exactly as _siteCoords_ does.
    const sitePos = Object.create(null);   // no prototype, so a site called "constructor" or "toString" is just a name
    const siteContact = Object.create(null);   // __56_: same keys and first-row-wins rule; the Sites tab's Contact (F) and Phone (G)
    try {
        const siteSheet = ss.getSheetByName('Sites');
        if (siteSheet && siteSheet.getLastRow() > 1) {
            const sData = siteSheet.getRange(2, 1, siteSheet.getLastRow() - 1, 13).getValues();
            sData.forEach(r => {
                const site = String(r[3] || '').trim(), co = String(r[2] || '').trim();
                if (!site) return;
                const keys = co ? [site, co + ' - ' + site] : [site];
                let pos;   // computed once per row: 'lat,lng' or ''
                keys.forEach(k => {
                    if (Object.prototype.hasOwnProperty.call(sitePos, k)) return;
                    if (pos === undefined) {
                        pos = '';
                        const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(r[12] || ''));
                        if (m) {
                            const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
                            if (!(Math.abs(lat) <= 0.001 || Math.abs(lng) <= 0.001 || Math.abs(lat) > 90 || Math.abs(lng) > 180)) pos = lat + ',' + lng;
                        }
                    }
                    sitePos[k] = pos;
                    siteContact[k] = { name: String(r[5] == null ? '' : r[5]).trim(), phone: String(r[6] == null ? '' : r[6]).trim() };   // __56_
                });
            });
        }
    } catch(e) {
        Logger.log('[getDashboardData] Could not read site positions: ' + e.toString());
    }

    const _now61 = Date.now();   // __61_ (S114-D1)
    const workers = data.map(r => {
        const obj = {};
        COLS.forEach(c => { obj[c[1]] = PHONE_INDICES.has(c[0]) ? String(r[c[0]] || '') : r[c[0]]; });
        const heard = (width >= LAST_HEARD_COL) ? _lastHeardMs_(r[LAST_HEARD_COL - 1]) : null;
        obj['Last Heard'] = heard === null ? '' : new Date(heard).toISOString();
        obj['Visit ID'] = (width >= VISIT_ID_COL) ? String(r[VISIT_ID_COL - 1] || '') : '';
        const siteName = String(obj['Location Name'] || '').trim();
        if (siteName && sitePos[siteName]) obj['Site GPS'] = sitePos[siteName];
        // __56_: who on site can find the worker - only when the site has a contact (name or phone)
        if (siteName && siteContact[siteName] && (siteContact[siteName].name || siteContact[siteName].phone)) {
            obj['Site Contact Name'] = siteContact[siteName].name;
            obj['Site Contact Phone'] = siteContact[siteName].phone;
        }
        return obj;
    });
    _trailAttach_(workers, _now61);   // __61_ (S114-D1): Trail only while overdue or in an alarm state; one cache read

    return {workers: workers, escalation_limit: CONFIG.ESCALATION_MINUTES, serverNow: new Date().toISOString(), build: TEMPLATE_BUILD};
}

function getGlobalForms() {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tSheet = ss.getSheetByName('Templates');
    if(!tSheet) return [];
    const tData = tSheet.getDataRange().getValues();
    const forms = [];
    for(let i=1; i<tData.length; i++) {
        const row = tData[i];
        if(row[2] === "ALL") {
            const questions = [];
            for(let q=4; q<34; q++) { if(row[q]) questions.push(row[q]); }
            forms.push({name: row[1], questions: questions});
        }
    }
    return forms;
}

function saveImage(b64, workerName, isSignature, formName) {   // __69_ (R31): formName optional
    if(!b64 || !CONFIG.PHOTOS_FOLDER_ID) return "";
    try {
        const blob = dataURItoBlob(b64);
        if (!blob) return "";

        const mainFolder = DriveApp.getFolderById(CONFIG.PHOTOS_FOLDER_ID);
        let targetFolder = mainFolder;
        if (workerName && workerName.length > 2) {
            const folders = mainFolder.getFoldersByName(workerName);
            if (folders.hasNext()) { targetFolder = folders.next(); } 
            else { targetFolder = mainFolder.createFolder(workerName); }
        }
        const now = new Date();
        const timeStr = Utilities.formatDate(now, CONFIG.TIMEZONE, "yyyy-MM-dd_HH-mm");
        const safeName = (workerName || "Unknown").replace(/[^a-zA-Z0-9]/g, ''); 
        const type = isSignature ? "Signature" : "Photo";
        const safeForm = String(formName || '').replace(/[^a-zA-Z0-9]/g, '').substring(0, 30);   // __69_ (R31)
        const fileName = `${timeStr}_${safeName}_${safeForm ? safeForm + '_' : ''}${type}_${Math.floor(Math.random()*100)}.jpg`;
        blob.setName(fileName); 
        
        const file = targetFolder.createFile(blob);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        return file.getUrl();
    } catch(e) { return "Error saving photo: " + e.toString(); }
}

/**
 * __69_ (S180-5): the model name only, for any caller that wants just that. The rule is _geminiChoose_ (version-sorted,
 * stable Flash names, 6-hour cache not used here).
 */
function getGeminiModel_(apiKey) {
    return _geminiChoose_(apiKey, false).model;
}

/**
 * __69_ (S180-2): the AI summary of one report, or null. data is ALREADY the held-back copy (_aiSafeAnswers_); the notes are
 * cleaned the same way here. Any failure records one 'ai' entry (health email) and returns null - the email then goes
 * without the AI block. Called only from _aiScribeFor_ (processFormEmail, after the lock).
 */
function smartScribe(data, type, notes, worker) {
    const key = _geminiKey_();
    if (!key) return null;
    const safeData = JSON.stringify(data || {});
    const safeNotes = _aiCleanText_(notes || '').trim();

    // THE MASTER EDITOR PROMPT (Universal for all Work Documents)
    const prompt = `You are the Lead Administrator for ${CONFIG.ORG_NAME}.
    Task: Convert the provided raw field data${safeNotes ? ' and informal notes' : ''} into a formal, structured professional report.
    Format: Professional work documentation.
    Language: Use formal ${CONFIG.LOCALE} English (e.g., if en-NZ, use 'authorised' instead of 'authorized').
    Context: This is a "${type}" report.
    Style: Clear, objective, and professional.
    Constraint: Correct all grammar/spelling. Do NOT invent new facts. Maintain technical specificities.
    Do not include placeholders such as [location held back] in your report.

    RAW DATA: ${safeData}${safeNotes ? '\n    FIELD NOTES: "' + safeNotes + '"' : ''}

    Output only the polished, professional report text.`;

    const r = _geminiGenerate_(key, prompt);
    if (!r.ok) {
        _svcFail_('ai', worker, (r.why || 'failed') + (r.tried && r.tried.length ? ' (' + r.tried.join(', then ') + ')' : ''));
        return null;
    }
    const aiText = String(r.text || '').trim();
    if (aiText.length < 5 || aiText.includes('I cannot')) {
        _svcFail_('ai', worker, 'empty or refused reply (' + r.model + ')');
        return null;
    }
    return aiText;
}

function sendJSON(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Monthly archive: moves closed Visits rows older than CONFIG.ARCHIVE_DAYS to the Archive sheet.
 * __39_ (F75-2): runs under the script lock, writes kept rows before trimming, retries once.
 * archiveOldData() is the monthly trigger; archiveOldDataRetry() is the one-off 1-hour retry.
 */
const ARCHIVE_LOCK_WAIT_MS   = 60000;
const ARCHIVE_RETRY_DELAY_MS = 60 * 60 * 1000;

function archiveOldData()      { _archiveAttempt_(false); }
function archiveOldDataRetry() { _archiveAttempt_(true);  }

function _archiveAttempt_(isRetry) {
    if (isRetry) _archiveDeleteRetryTriggers_(); // the one-off retry trigger has done its job
    const lock = LockService.getScriptLock();
    let got = false;
    try { got = lock.tryLock(ARCHIVE_LOCK_WAIT_MS); } catch (e) { got = false; }
    if (!got) {
        _jobMark_('archiveOldData', false, 'script lock not obtained within 60 s' + (isRetry ? ' (retry)' : ' - retry scheduled'));
        _archiveLockFailed_(isRetry);
        return;
    }
    try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        const sheet = ss.getSheetByName('Visits');
        if (!sheet) { _jobMark_('archiveOldData', false, 'Visits sheet not found'); return; }
        const today = new Date();
        const cutoff = new Date(today.setDate(today.getDate() - CONFIG.ARCHIVE_DAYS));
        const v = _archiveVisits_(ss, sheet, cutoff);   // throws on a failure after rows were written (flagged below)
        // __45_ (F90-3): Forms by age, same job, same lock. A Forms failure never undoes the Visits archive.
        let f = null, fErr = null;
        try { f = _archiveForms_(ss, cutoff); } catch (e2) { fErr = e2; }
        const vNote = v.note || (v.moved + ' row(s) archived, ' + v.kept + ' kept');
        if (fErr) {
            _jobMark_('archiveOldData', false, vNote + '; Forms archive failed: ' + String(fErr).substring(0, 100));
            _archiveFlag_('The Forms archive failed: ' + String(fErr).substring(0, 200) + '. Visits: ' + vNote +
                          '. Check the Forms and FormsArchive sheets before running it again - rows may already be in FormsArchive.');
            return;
        }
        _jobMark_('archiveOldData', !v.fitFailed, vNote + '; ' + f.moved + ' form(s) archived, ' + f.kept + ' kept');
    } catch (err) {
        _jobMark_('archiveOldData', false, 'run failed: ' + String(err).substring(0, 150));
        _archiveFlag_('The archive run failed: ' + String(err).substring(0, 200) + '. Check the Audit and Archive sheets before running it again - rows may already be in Archive.');
        throw err;
    } finally {
        // flush before release, as in doPost and checkOverdueVisits
        try { SpreadsheetApp.flush(); } catch (_) {}
        lock.releaseLock();
    }
}

/**
 * __45_: the Visits half of the archive (was inline in _archiveAttempt_). Closed rows older than cutoff move to Archive.
 * F90-1: Archive is widened and lengthened BEFORE anything is written; if Sheets refuses, nothing moves, Visits is untouched
 * and the run is flagged. F90-2: header row on create; a tab with data in row 1 (A1 a date) gets one header row above it.
 * Returns { moved, kept, note?, fitFailed? }. Throws only after rows may have been written (the caller flags it).
 */
function _archiveVisits_(ss, sheet, cutoff) {
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return { moved: 0, kept: 0, note: 'Visits has no data rows - nothing to archive' };
    const keep = [data[0]];
    const move = [];
    for (let i = 1; i < data.length; i++) {
        const st = String(data[i][10]); // __39_: Sheets may hold a non-text value in col K
        if (new Date(data[i][0]) < cutoff && (st.includes('DEPARTED') || st.includes('SAFE') || st.includes('COMPLETED'))) { move.push(data[i]); } else { keep.push(data[i]); }
    }
    const width = data[0].length;
    let archive;
    // Everything that can be refused (create, widen, header, lengthen) happens before the first row is written.
    try {
        archive = ss.getSheetByName('Archive');
        const created = !archive;
        if (created) archive = ss.insertSheet('Archive');
        _sheetFitCols_(archive, width);
        _archiveHeader_(archive, data[0], created);
        if (move.length) _sheetFitRows_(archive, archive.getLastRow() + move.length);
    } catch (e) {
        const msg = 'Archive tab could not be prepared (' + String(e).substring(0, 150) + ') - nothing moved, Visits unchanged';
        _audit_('archiveOldData:FIT-FAILED', '', '', '', '', '', '', msg);
        _archiveFlag_('The archive did not run: ' + msg + '. Unprotect the Archive tab or widen it to ' + width + ' columns, then run archiveOldData again.');
        return { moved: 0, kept: keep.length - 1, fitFailed: true, note: 'nothing moved - Archive tab could not be prepared' };
    }
    if (move.length > 0) {
        archive.getRange(archive.getLastRow() + 1, 1, move.length, width).setValues(move.map(_textKeepRow_(ARCHIVE_TEXT_IDX_VISITS)));   // __58_ (S3-5), __61_ (P2-7)
        // __39_: kept rows are written over the top of Visits FIRST, then the leftover rows
        // below them are cleared. The sheet is never empty, and a failure between the two
        // calls leaves duplicates (recoverable) instead of a wiped sheet.
        sheet.getRange(1, 1, keep.length, keep[0].length).setValues(keep.map(_textKeepRow_(ARCHIVE_TEXT_IDX_VISITS)));   // __58_ (S3-5), __61_ (P2-7)
        if (data.length > keep.length) {
            sheet.getRange(keep.length + 1, 1, data.length - keep.length, keep[0].length).clearContent();
        }
        _audit_('archiveOldData', '', '', '', '', '', '', 'Visits sheet rewritten (write then trim): ' + move.length + ' row(s) archived, ' + (keep.length - 1) + ' kept');
    } else {
        // __41_: a run that moves nothing must still leave a trace (it used to look like a run that never happened).
        _audit_('archiveOldData:none', '', '', '', '', '', '', 'run complete: 0 row(s) eligible, ' + (keep.length - 1) + ' kept');
    }
    return { moved: move.length, kept: keep.length - 1 };
}

/**
 * __45_ (F90-2): make sure Archive row 1 is the Visits header. New or empty tab: write it. A1 = 'Timestamp': fill any
 * blank header cells (e.g. 'Visit ID' on a tab that pre-dates col AB). A1 a date (data in row 1, no header ever): insert
 * one row above it, once. Anything else in A1: leave it and audit.
 */
function _archiveHeader_(archive, header, created) {
    const width = header.length;
    if (created || archive.getLastRow() === 0) {
        archive.getRange(1, 1, 1, width).setValues([header]);
        try { archive.setFrozenRows(1); } catch (_) {}
        return;
    }
    const row1 = archive.getRange(1, 1, 1, width).getValues()[0];
    const a1 = row1[0];
    if (String(a1).trim() === 'Timestamp') {
        let changed = false;
        const merged = row1.map(function (v, c) {
            if (String(v === null || v === undefined ? '' : v).trim() === '' && String(header[c] || '').trim() !== '') { changed = true; return header[c]; }
            return v;
        });
        if (changed) {
            archive.getRange(1, 1, 1, width).setValues([merged]);
            _audit_('archiveOldData:header-filled', '', '', '', '', '', '', 'blank Archive header cells filled from Visits row 1');
        }
        return;
    }
    if (_looksLikeDate_(a1)) {
        archive.insertRowsBefore(1, 1);
        archive.getRange(1, 1, 1, width).setValues([header]);
        try { archive.setFrozenRows(1); } catch (_) {}
        _audit_('archiveOldData:header-added', '', '', '', '', '', '', 'Archive row 1 was data (A1 = ' + String(a1).substring(0, 40) +
                ') - Visits header row inserted above it (one-off)');
        return;
    }
    _audit_('archiveOldData:header-unknown', '', '', '', '', '', '', 'Archive A1 is neither the header nor a date ("' +
            String(a1).substring(0, 40) + '") - left as it is; rows appended below');
}

/** __45_ (F90-3): Forms rows older than cutoff move to FormsArchive (header on create). Write then trim. Throws on failure. */
function _archiveForms_(ss, cutoff) {
    const fsh = ss.getSheetByName(FORMS_SHEET_NAME);
    if (!fsh || fsh.getLastRow() <= 1) {
        _audit_('archiveForms:none', '', '', '', '', '', '', 'run complete: no Forms rows');
        return { moved: 0, kept: 0 };
    }
    const data = fsh.getDataRange().getValues();
    const keep = [data[0]];
    const move = [];
    for (let i = 1; i < data.length; i++) {
        const t = new Date(data[i][0]);
        if (!isNaN(t.getTime()) && t < cutoff) move.push(data[i]); else keep.push(data[i]);
    }
    if (!move.length) {
        _audit_('archiveForms:none', '', '', '', '', '', '', 'run complete: 0 form(s) eligible, ' + (keep.length - 1) + ' kept');
        return { moved: 0, kept: keep.length - 1 };
    }
    const width = data[0].length;
    let fa = ss.getSheetByName(FORMS_ARCHIVE_SHEET_NAME);
    const created = !fa;
    if (created) fa = ss.insertSheet(FORMS_ARCHIVE_SHEET_NAME);
    _sheetFitCols_(fa, width);
    if (created || fa.getLastRow() === 0) {
        fa.getRange(1, 1, 1, width).setValues([data[0]]);
        try { fa.setFrozenRows(1); } catch (_) {}
    } else {
        // __47_ (R47): an archive made before a new Forms column gets the missing header cells
        const h = fa.getRange(1, 1, 1, width).getValues()[0];
        let changed = false;
        for (let c = 0; c < width; c++) if (!String(h[c] || '').trim() && data[0][c]) { h[c] = data[0][c]; changed = true; }
        if (changed) fa.getRange(1, 1, 1, width).setValues([h]);
    }
    _sheetFitRows_(fa, fa.getLastRow() + move.length);
    fa.getRange(fa.getLastRow() + 1, 1, move.length, width).setValues(move.map(_textKeepRow_(ARCHIVE_TEXT_IDX_FORMS)));   // __58_ (S3-5), __61_ (P2-7)
    // Same safety order as Visits: kept rows written over the top first, then the leftover rows cleared.
    fsh.getRange(1, 1, keep.length, width).setValues(keep.map(_textKeepRow_(ARCHIVE_TEXT_IDX_FORMS)));   // __58_ (S3-5), __61_ (P2-7)
    if (data.length > keep.length) fsh.getRange(keep.length + 1, 1, data.length - keep.length, width).clearContent();
    _audit_('archiveForms', '', '', '', '', '', '', 'Forms sheet rewritten (write then trim): ' + move.length + ' form(s) archived, ' + (keep.length - 1) + ' kept');
    return { moved: move.length, kept: keep.length - 1 };
}

/** __45_ (F90-1): widen / lengthen a sheet so a write of that size is inside its dimensions (Sheets throws otherwise). */
function _sheetFitCols_(sh, width) {
    const m = sh.getMaxColumns();
    if (m < width) sh.insertColumnsAfter(m, width - m);
}
function _sheetFitRows_(sh, lastRowNeeded) {
    const m = sh.getMaxRows();
    if (m < lastRowNeeded) sh.insertRowsAfter(m, lastRowNeeded - m);
}

/** __45_ (F90-2): a Sheets date value, or a string that starts with an ISO date and parses. */
function _looksLikeDate_(v) {
    if (Object.prototype.toString.call(v) === '[object Date]') return !isNaN(v.getTime());
    const s = String(v === null || v === undefined ? '' : v).trim();
    return /^\d{4}-\d{2}-\d{2}/.test(s) && !isNaN(new Date(s).getTime());
}

/** Lock not obtained: first time schedule one retry in 1 hour; a failed retry flags. */
function _archiveLockFailed_(isRetry) {
    if (isRetry) {
        _archiveFlag_('The retry also could not get the script lock (waited 60 s). The monthly archive did not run. It will run at the next monthly trigger, or run archiveOldData by hand.');
        return;
    }
    _audit_('archiveOldData:LOCK-BUSY', '', '', '', '', '', '', 'Script lock not obtained within 60 s - archive skipped, retry scheduled in 1 hour');
    try {
        _archiveDeleteRetryTriggers_(); // never leave two retries queued
        ScriptApp.newTrigger('archiveOldDataRetry').timeBased().after(ARCHIVE_RETRY_DELAY_MS).create();
    } catch (e) {
        _archiveFlag_('The script lock was busy and the 1-hour retry could not be scheduled: ' + String(e).substring(0, 200) + '. The monthly archive did not run.');
    }
}

function _archiveDeleteRetryTriggers_() {
    try {
        ScriptApp.getProjectTriggers().forEach(function(t) {
            if (t.getHandlerFunction() === 'archiveOldDataRetry') ScriptApp.deleteTrigger(t);
        });
    } catch (e) { console.warn('[archive] could not clear retry triggers: ' + e); }
}

/** Record, audit and email an archive failure. The daily health email carries it until reported. Never throws. */
function _archiveFlag_(msg) {
    try { sp.setProperty('ARCHIVE_FAILED', new Date().toISOString() + ' | ' + String(msg).substring(0, 400)); } catch (_) {}
    _audit_('archiveOldData:FLAG', '', '', '', '', '', '', msg);
    try {
        const recipient = (CONFIG.HEALTH_EMAIL && CONFIG.HEALTH_EMAIL.includes('@'))
            ? CONFIG.HEALTH_EMAIL
            : Session.getEffectiveUser().getEmail();
        MailApp.sendEmail({
            to: recipient,
            subject: '\u26a0\ufe0f OTG monthly archive did not run - ' + CONFIG.ORG_NAME,
            htmlBody: '<p>' + _escHtml(String(msg)) + '</p><p>The Visits sheet is still in service and alerts are not affected. Old rows stay in Visits until the archive runs.</p>'
        });
    } catch (e) { console.warn('[archive] flag email failed: ' + e); }
}

function sendWeeklySummary() { _jobRun_('sendWeeklySummary', _sendWeeklySummaryImpl_); }

function _sendWeeklySummaryImpl_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Visits');
  if(!sheet) return { __jobSkip: 'Visits sheet not found' };
  const data = sheet.getDataRange().getValues();
  const now = new Date();
  const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  let count = 0, distance = 0, alerts = 0;
  for(let i=1; i<data.length; i++) {
    const rowTime = new Date(data[i][0]);
    if(rowTime > oneWeekAgo) {
      count++;
      if(data[i][18]) distance += Number(data[i][18]);
      if(data[i][10].toString().includes("EMERGENCY")) alerts++;
    }
  }
  const html = `<h2>Weekly Safety Report</h2><p><strong>Period:</strong> Last 7 Days</p><table border="1" cellpadding="10" style="border-collapse:collapse;"><tr><td><strong>Total Visits</strong></td><td>${count}</td></tr><tr><td><strong>Distance Traveled</strong></td><td>${distance.toFixed(2)} km</td></tr><tr><td><strong>Safety Alerts</strong></td><td style="color:${alerts>0?'red':'green'}">${alerts}</td></tr></table><p><em>Generated by OTG AppSuite</em></p>`;
  MailApp.sendEmail({to: Session.getEffectiveUser().getEmail(), subject: "Weekly Safety Summary", htmlBody: html});
}

function sendResponse(e, data) {
    const json = JSON.stringify(data);
    if (e && e.parameter && e.parameter.callback) {
        // __60_ (S3-8): only a plain function name is ever wrapped round the reply
        if (!_callbackOk_(e.parameter.callback))
            return ContentService.createTextOutput(JSON.stringify({ status: 'error', message: 'Bad callback' })).setMimeType(ContentService.MimeType.JSON);
        return ContentService.createTextOutput(`${e.parameter.callback}(${json})`)
            .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return ContentService.createTextOutput(json)
        .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Resolves the current ORS API version by trying known versions in order.
 * Caches the result in _orsVersion for the lifetime of the execution.
 * Returns a version string (e.g. "v2") or null if no version responds.
 */
function getOrsVersion_(apiKey) {
    if (_orsVersion) return _orsVersion;
    const versions = ['v2', 'v3'];
    for (const v of versions) {
        try {
            const resp = UrlFetchApp.fetch(
                `https://api.heigit.org/openrouteservice/${v}/directions/driving-car?api_key=${apiKey}&start=174.776,-41.286&end=174.777,-41.287`,
                { method: 'get', muteHttpExceptions: true }
            );
            const code = resp.getResponseCode();
            // 200 = success; 400 = bad params but endpoint exists; 401/403 = auth issue but endpoint exists
            if (code !== 404 && code !== 410) {
                _orsVersion = v;
                return v;
            }
        } catch(e) { /* try next version */ }
    }
    return null;
}

// SECURE ORS PROXY (Fixes API Key Leakage)
function getRouteDistance(start, end) {
  if (!CONFIG.ORS_API_KEY || CONFIG.ORS_API_KEY.length < 5) return null;
  
  let _why = 'no answer';   // __69_ (S176, S177-T2): a failure with a key set is recorded
  try {
    // Reverse coordinates for ORS requirements (lon,lat)
    const p1 = start.split(',').reverse().join(',');
    const p2 = end.split(',').reverse().join(',');

    const v = getOrsVersion_(CONFIG.ORS_API_KEY);
    if (!v) { _roadFail_('a-to-b', 'no directions API version answered'); return null; }
    const url = `https://api.heigit.org/openrouteservice/${v}/directions/driving-car?api_key=${CONFIG.ORS_API_KEY}&start=${p1}&end=${p2}`;
    const response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    
    if (response.getResponseCode() === 200) {
      const json = JSON.parse(response.getContentText());
      const meters = json.features[0].properties.segments[0].distance;
      return (meters / 1000).toFixed(2); // Return km
    }
    _why = 'HTTP ' + response.getResponseCode();
  } catch (e) {
    console.warn("ORS Proxy Error: " + e.toString());
    _why = 'error - ' + String(e && e.name || 'no answer').substring(0, 40);
  }
  _roadFail_('a-to-b', _why);   // __69_
  return null;
}

/**
 * ORS WAYPOINT ROUTING
 * Accepts a pipe-delimited breadcrumb trail ("lat,lng|lat,lng|...") collected
 * by the worker app during a travel session. Decimates to ≤25 points (well
 * within the ORS free-tier limit), then POST-routes through all of them.
 *
 * This gives road-accurate distance along the path actually driven, rather than
 * the theoretical A→B route that getRouteDistance() returns.
 *
 * ORS POST endpoint returns json.routes[0].summary.distance in metres.
 * Note: ORS expects coordinates as [longitude, latitude] — opposite of our
 * internal convention of "lat,lng".
 */
function getRouteDistanceWithTrail(trailStr) {
    // __62_ (F127-1 fix 3): same name and answer (km as text, or null) for every caller; the work is in _routeTrail_.
    const r = _routeTrail_(trailStr);
    return r ? r.km : null;
}

/**
 * Decimates a coordinate array to at most maxPoints by uniform sampling,
 * always preserving the first and last points (trip start and end).
 */
function _decimateTrail(points, maxPoints) {
    if (points.length <= maxPoints) return points;
    const result = [points[0]];
    const step = (points.length - 1) / (maxPoints - 1);
    for (let i = 1; i < maxPoints - 1; i++) {
        result.push(points[Math.round(i * step)]);
    }
    result.push(points[points.length - 1]);
    return result;
}

/**
 * PRIVACY SWEEP: Automatically moves private 'Note to Self' sent emails to the trash.
 * This should be set to run on a time-based trigger (e.g., every hour).
 */
function cleanupPrivateSentNotes() {
  try {
    // Search only in the Sent folder for the specific private subject line
    const threads = GmailApp.search('label:sent subject:"[PRIVATE] Note to Self"');
    
    if (threads.length > 0) {
      for (let i = 0; i < threads.length; i++) {
        threads[i].moveToTrash();
      }
      console.log(`Privacy Sweep: Moved ${threads.length} private threads to trash.`);
    }
    _jobMark_('cleanupPrivateSentNotes', true, threads.length + ' thread(s) trashed');
  } catch (e) {
    console.warn("Privacy Sweep Error: " + e.toString());
    _jobMark_('cleanupPrivateSentNotes', false, e.toString());
  }
}

/**
 * REFINED: getSyncData with Unified Targeting
 * Logic: Pulls worker groups and applies a single Targeting Engine to filter all data.
 */
function getSyncData(workerName, deviceId, isHQ, alarmId, alarmCheck) {   // __63_ (BE4): alarmId optional; __64_ (BE6): alarmCheck optional
    // 1. THE TARGETING ENGINE - __55_ (R75): one shared copy, so the broadcast push picks exactly the same workers
    const isAuthorised = _targetMatch_;

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const stSheet = ss.getSheetByName('Staff');
    const wNameSafe = (workerName || "").toString().toLowerCase().trim();
    
    if (!stSheet) return {status: "error", message: "Staff sheet missing."};
    
    const stData = stSheet.getDataRange().getValues();
    let workerFound = false;
    let workerGroups = ""; 
    let meta = {};

    // 2. Identify Worker & Their Groups
    for (let i = 1; i < stData.length; i++) {
        if ((stData[i][0] || "").toString().toLowerCase().trim() === wNameSafe) {
            // Column C (index 2) is 'Status' — block Inactive workers at the gate.
            const staffStatus = (stData[i][2] || '').toString().trim().toLowerCase();
            if (staffStatus === 'inactive') return {status: "error", message: "Access Denied."};
            // __59_ (S3-3): only the registered phone may sync (empty col E allowed for first-time setup). The worker app shows
            // "DEVICE NOT AUTHORISED" for this reply.
            if (!_syncPhoneOk_(stData[i], deviceId, isHQ)) return { status: 'device_denied', message: SYNC_DENIED_MSG };
            workerFound = true;
            // Column D (Index 3) is 'Group Membership'
            workerGroups = (stData[i][3] || "").toString().toLowerCase(); 
            meta.lastVehCheck = stData[i][5];
            meta.wofExpiry = stData[i][6];
            // __48_ (R04): the worker's reminder topic once it exists (Staff col J) - only to the phone bound in col E.
            const _wt = String(stData[i][WORKER_TOPIC_COL - 1] == null ? '' : stData[i][WORKER_TOPIC_COL - 1]).trim();
            const _bound = String(stData[i][4] || '').trim();
            if (_wt && _topicOk_(_wt) && (!_bound || _bound === String(deviceId || '').trim())) {
                meta.workerTopic = _wt;
                meta.ntfyServer = _ntfyPublicServer_();
            }
            // __66_ (S158B section C): the admin-set contacts, only to the phone in col E when it equals Trusted Phone.
            try { const _oc = _stOrgContacts_(stData[0], stData[i], deviceId, isHQ); if (_oc) meta.orgContacts = _oc; } catch (_) {}
            break; 
        }
    }

    if (!workerFound) return {status: "error", message: "Access Denied."};

    // 3. Filter Sites
    const sites = [];
    const siteSheet = ss.getSheetByName('Sites');
    if (siteSheet) {
        const sData = siteSheet.getDataRange().getValues();
        for (let i = 1; i < sData.length; i++) {
            if (isAuthorised(sData[i][0], wNameSafe, workerGroups)) {
                sites.push({ 
                    template: sData[i][1], company: sData[i][2], siteName: sData[i][3], 
                    address: sData[i][4], contactName: sData[i][5], 
                    contactPhone: sData[i][6], contactEmail: sData[i][7], 
                    notes: sData[i][8], emergencyProcedures: sData[i][9],
                    riskLevel: sData[i][10] || '',  // Column K — Low / Medium / High / Critical
                    preVisitForm: sData[i][11] === true || sData[i][11] === 'TRUE' || sData[i][11] === 'true',  // Column L
                    logoUrl: _logoUrl_(sData[i][SITES_LOGO_COL - 1])   // __61_: Column N, https only (Drive links -> thumbnail)
                });
            }
        }
    }
    
    // 4. Filter Templates (Forms)
    const forms = [];
    const cachedTemplates = {};
    const tSheet = ss.getSheetByName('Templates');
    if (tSheet) {
        const tData = tSheet.getDataRange().getValues();
        for (let i = 1; i < tData.length; i++) {
            if (isAuthorised(tData[i][2], wNameSafe, workerGroups)) {
                const questions = [];
                for (let q = 4; q < 34; q++) { if (tData[i][q]) questions.push(tData[i][q]); }
                // Col A (type) is read and passed through but not acted on by the worker or backend.
                // Originally intended to distinguish REPORT (submitted at visit conclusion) from
                // FORM (standalone, via the Forms Library). That distinction collapsed because REPORT
                // templates also need to appear in the Forms Library for retrospective gap-filling
                // (e.g. a visit or trip that wasn't recorded at the time). Both types now follow the
                // same rendering and submission path. The column is retained for admin readability only.
                forms.push({name: tData[i][1], type: tData[i][0], questions: questions, formTiming: (tData[i][34] || '').toString().trim().toLowerCase()});
                cachedTemplates[tData[i][1]] = questions;
            }
        }
    }

// 5. Filter Notices (History)
    const noticeHistory = [];
    const noticeSheet = ss.getSheetByName('Notices');
    if (noticeSheet) {
        const nData = noticeSheet.getDataRange().getValues();
        for (let i = nData.length - 1; i > 0 && noticeHistory.length < 10; i--) {
            if (nData[i][6] === 'Active' && isAuthorised(nData[i][7], wNameSafe, workerGroups)) {
                noticeHistory.push({
                    id: nData[i][1], priority: nData[i][2], title: nData[i][3], 
                    content: nData[i][4], date: nData[i][0]
                });
            }
        }
        meta.noticeHistory = noticeHistory; 
        if (noticeHistory.length > 0) meta.activeNotice = noticeHistory[0];
    }
  
// 6. Filter Resources
    const resources = [];
    const resSheet = ss.getSheetByName('Resources');
    if (resSheet) {
        const rData = resSheet.getDataRange().getValues();
        for (let i = 1; i < rData.length; i++) {
            if (isAuthorised(rData[i][4], wNameSafe, workerGroups)) {
                resources.push({
                    category: rData[i][0], title: rData[i][1], 
                    type: rData[i][2], url: rData[i][3]
                });
            }
        }
        meta.resources = resources;
    }
    
    meta.settings = _settingsForPhone_();   // __48_ (R04, R33): the Settings tab; the phone uses it before config.json
    meta.backendBuild = TEMPLATE_BUILD;     // __51_: worker __24_ posts WELFARE_MISSED only to a backend that knows it
    // __63_ (BE4): the state of the phone's saved alarm, only when the phone asks (older phones send no alarmId)
    if (alarmId !== undefined && alarmId !== null && String(alarmId).trim() !== '') meta.alarmState = _alarmStateFor_(workerName, alarmId);
    // __64_ (BE6): an open no-visit alarm of this worker, only when the phone asks (alarmCheck=1; older phones never do)
    if (String(alarmCheck == null ? '' : alarmCheck).trim() === '1') meta.openAlarm = _openAlarmFor_(workerName);
    return {sites, forms, cachedTemplates, meta, version: CONFIG.VERSION};
}
// __55_ (R75): handleBroadcast() now lives in section __55_ at the end of the file (master key, target, phone pushes).

// __51_ (R63, F101-2): updateSiteEmergencyProcedures() now lives at the end of the file (section 51).

/**
 * MISSION-CRITICAL: Notice Acknowledgment Logger
 * Appends worker name to Column I of the Notices tab.
 */
function handleNoticeAck(p) {
    const ss       = SpreadsheetApp.getActiveSpreadsheet();
    const noticesSheet = ss.getSheetByName('Notices');
    const noticeId = p.noticeId;
    const worker   = p['Worker Name'];

    if (!noticesSheet) return { status: "error", message: "Notices tab missing" };

    // 1. Update the Notices sheet Acknowledged By column (col I, index 8)
    const noticeData = noticesSheet.getDataRange().getValues();
    let noticeLabel  = noticeId; // fallback identifier for the audit note
    for (let i = 1; i < noticeData.length; i++) {
        if (noticeData[i][1] === noticeId) {
            noticeLabel = String(noticeId) + (noticeData[i][2] ? ' (' + String(noticeData[i][2]) + ')' : '');   // __55_ (F107-6): col A is the date
            let currentAcks = noticeData[i][8]
                ? noticeData[i][8].toString().split(',').map(s => s.trim())
                : [];
            if (!currentAcks.includes(worker)) {
                currentAcks.push(worker);
                noticesSheet.getRange(i + 1, 9).setValue(_cell_(currentAcks.join(', ')));
            }
            break;
        }
    }

    // 2. Append an audit note to the current open visit row in the Visits sheet.
    // Deliberately does NOT call handleWorkerPost() and does NOT touch col K
    // (Alarm Status). A broadcast acknowledgement is not a visit lifecycle event —
    // writing NOTICE_ACK to col K caused checkOverdueVisits() to treat the visit
    // as closed and stop escalation while the worker was still overdue.
    try {
        const visitsSheet = ss.getSheetByName('Visits');
        if (visitsSheet && visitsSheet.getLastRow() > 1) {
            // __59_ (P2-8): the worker's LATEST row (shared finder), and only when it is open. Before: the most recent OPEN row,
            // which could be an old abandoned visit.
            const _lrN = _latestRowFor_(visitsSheet, worker);
            _rfInvalidate_();
            if (_lrN && !_rfClosed_(_lrN.status)) {
                const existing = _lrN.data[11] ? String(_lrN.data[11]) : ''; // col L = Notes
                visitsSheet.getRange(_lrN.row, 12).setValue(_cell_(
                    existing + ` [NOTICE_ACK: ${noticeLabel}]`
                ));
            }
        }
    } catch (e) {
        // Non-fatal — the Notices sheet update above already succeeded
        Logger.log('handleNoticeAck: visit note append failed: ' + e.message);
    }

    return { status: "success" };
}

/**
 * HELPER: Unified Escalation Handler
 * Logic: Appends row and routes to Primary (isDual=false) or Both (isDual=true).
 */
function triggerEscalation(sheet, entry, newStatus, isDual, rowNum) {
    // __43_: kept for compatibility (no caller in this file). The checker uses _escalationWrite_ and sends the
    // alerts itself after releasing the script lock.
    const job = _escalationWrite_(sheet, entry, newStatus, isDual, rowNum);
    _sendOrQueue_('escalation', function () { triggerAlerts(job.payload, job.type); });
}

/** __43_: the sheet half of an escalation step (col A, K, L). Returns the alert job { payload, type } - not sent here. */
function _escalationWrite_(sheet, entry, newStatus, isDual, rowNum) {
    // ONE-ROW-PER-VISIT: Update the existing row in place rather than appending a new one.
    // rowNum is the 1-based sheet row index passed from checkOverdueVisits() via latest[worker].r.
    // This ensures every visit lifecycle event (ARRIVED → EMERGENCY → USER_SAFE_CONFIRMED → DEPARTED)
    // lands on a single row, making the sheet audit log clean and preventing handleWorkerPost()
    // from losing the row context when the worker submits their report post-alarm resolution.
    const escalationTs = new Date().toISOString();
    const updatedNotes = (entry[11] || '') + ` [AUTO-${newStatus}]`;
    sheet.getRange(rowNum, 1).setValue(escalationTs);   // col A: Timestamp
    _localColSet_(sheet, rowNum, new Date(escalationTs));   // __47_ (R47): col AC
    // __42_ (B1, A7): never overwrite PANIC/SOS/DURESS (rank 4+) in col K. The ladder's memory is in
    // col AA, so col K no longer needs the tier text. Col A, the Notes tag and the alerts are unchanged.
    if (_alarmRank_(String(entry[10] || '')) >= 4) {
        sheet.getRange(rowNum, 12).setValue(updatedNotes);   // col L: Notes
        _audit_('triggerEscalation:k-kept', entry[2], rowNum, entry[10], '', newStatus, '',
                'col K holds PANIC/DURESS - not overwritten; col A and L written - alerts follow');
    } else {
        sheet.getRange(rowNum, 11).setValue(newStatus);      // col K: Alarm Status
        sheet.getRange(rowNum, 12).setValue(updatedNotes);   // col L: Notes
        _audit_('triggerEscalation', entry[2], rowNum, entry[10], newStatus, '', '', 'escalation step written (col A, K, L) - alerts follow');
    }
    return _escalationPayload_(sheet, entry, newStatus, isDual);
}

/** __43_: build the alert job for an escalation step from the Visits row (and Staff ntfy topics). No writes. */
function _escalationPayload_(sheet, entry, newStatus, isDual) {
    // Look up ntfy topics from the Staff sheet — they are not stored in Visits rows.
    // Silently degrades to empty strings if the sheet is missing or the row isn't found.
    let emgNtfy = '', escNtfy = '';
    try {
        const staffSheet = sheet.getParent().getSheetByName('Staff');
        if (staffSheet) {
            const staffData = staffSheet.getDataRange().getValues();
            for (let j = 1; j < staffData.length; j++) {
                if (staffData[j][0] === entry[2]) {
                    emgNtfy = (staffData[j][7] || '').toString().trim(); // Column H
                    escNtfy = (staffData[j][8] || '').toString().trim(); // Column I
                    break;
                }
            }
        }
    } catch (e) { console.error('ntfy Staff lookup failed: ' + e.toString()); }

    const payload = {
        'Worker Name':               entry[2],
        'Worker Phone Number':       entry[3],
        'Emergency Contact Name':    entry[4],
        'Emergency Contact Number':  entry[5],
        'Emergency Contact Email':   entry[6],
        'Emergency Contact Ntfy':    emgNtfy,
        'Escalation Contact Name':   entry[7],
        'Escalation Contact Number': isDual ? entry[8] : "",
        'Escalation Contact Email':  isDual ? entry[9] : "",
        'Escalation Contact Ntfy':   isDual ? escNtfy : "",
        'Contact Scope':             isDual ? 'both' : 'primary',   // __45_ (F89-1): read by triggerAlerts
        'Alarm Status':              newStatus,
        'Notes':                     `Alert: Worker is ${newStatus}.`,
        'Visit Notes':               String(entry[11] || ''),
        'Location Name':             entry[12],
        'Location Address':          entry[13],
        'Last Known GPS':            entry[14],
        'GPS Timestamp':             entry[15] || '',
        'Battery Level':             entry[16],
        'Anticipated Departure Time': entry[20] || ''   // __46_ (R36): the due time, for "N MIN OVERDUE" in the alerts
    };
    // __72_ (S211-D2): the row holds a DURESS - triggerAlerts drops tap-to-call and adds the duress call line (overdue alerts only).
    if (_alarmRank_(String(entry[10] || '')) === 5) payload['Row Under Duress'] = 'true';
    return { payload: payload, type: isDual ? "CRITICAL ESCALATION" : "OVERDUE WARNING" };
}

/**
 * NEW: handleSafetyResolution
 * Logic: Notifies both contacts that the emergency has ended.
 */
function handleSafetyResolution(p, forceNotify, forceScope, forceStillMonitored) {
    let _stillMonitored = !!(forceNotify && forceStillMonitored);   // __53_: HQ resolve, worker still on site // __43_ (D2): the clear leaves an open visit row - the visit is still monitored
    let _audience = forceNotify ? (forceScope || 'both') : 'none';   // __45_ (F89-2): who gets the All Clear
    // GUARD: Scan the sheet BEFORE handleWorkerPost runs, because handleWorkerPost
    // will overwrite the open alarm row's status to USER_SAFE_CONFIRMED — after which
    // the scan would hit the 'SAFE' break condition and incorrectly return alertWasSent=false,
    // suppressing All Clear every time.
    //
    // forceNotify=true bypasses this guard entirely and skips the handleWorkerPost() call.
    // Used by handleResolvePost() which has already updated the sheet row before calling here —
    // so the guard would always find USER_SAFE (not an alarm) and wrongly suppress All Clear.
    if (!forceNotify) {
        // __42_ B2: one All Clear per clear. The outbox retries until it reads "success", so the same
        // clear can arrive twice; handleWorkerPost already discards the duplicate row write, and now the
        // All Clear is not sent a second time either.
        if (p.idempotencyKey && _idemSeen_(p.idempotencyKey)) {
            _audit_('handleSafetyResolution:duplicate', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey,
                    'clear already processed - no second All Clear');
            return { status: 'success', duplicate: true };
        }
        const workerNameCheck = (p['Worker Name'] || '').toString().trim();
        let alertWasSent = false;
        let latestOpenVisit = false;   // __42_: latest row is an open visit row (has a due time)
        try {
            const ss = SpreadsheetApp.getActiveSpreadsheet();
            const sheet = ss.getSheetByName('Visits');
            if (sheet) {
                // __44_ (F87-4): "alerted" is decided by _contactsAlerted_ (what was sent), not by words in col K.
                // __42_ B2/B4: decide on the worker's LATEST row only. A PIN clear now leaves the visit
                // row open as ARRIVED/TRAVELLING, so walking back past it could find an older visit's
                // alarm and send a wrong All Clear. PRE_VISIT / DATA_ENTRY_ONLY records are skipped.
                // __59_ (P2-8): the shared row finder - the same row handleWorkerPost and the gate act on.
                const _lrS = _latestRowFor_(sheet, workerNameCheck, _readWidth_(sheet));
                const data = _lrS ? [null, _lrS.data] : [null];
                for (let i = data.length - 1; i > 0; i--) {
                    if (data[i]) {
                        const rowStatus = (data[i][10] || '').toString().toUpperCase();
                        _audience = _alertAudience_(data[i]);            // __45_ (F89-2): who was alerted
                        if (_audience !== 'none') alertWasSent = true;
                        const closed = rowStatus.includes('DEPARTED') || rowStatus.includes('COMPLETED') || rowStatus.includes('SAFE');
                        const due = new Date(data[i][20]);
                        latestOpenVisit = !closed && !!data[i][20] && !isNaN(due.getTime());
                        break;
                    }
                }
            }
        } catch(e) { console.warn('All Clear guard: ' + e); }

        if (!alertWasSent) {
            // __42_ B3: no alarm reached the server (e.g. the clear overtook a standard OVERDUE ALARM still
            // queued on the phone), so no All Clear - but an open visit row still records the clear and
            // takes the new due time from the post, so the server and phone agree on when to alarm.
            if (latestOpenVisit) {
                handleWorkerPost(p);
                _audit_('handleSafetyResolution:no-alarm', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey,
                        'latest row is an open visit with no alarm - clear recorded, All Clear not sent');
            }
            console.log('All Clear suppressed — no alarm was sent for ' + (p['Worker Name'] || ''));
            return { status: 'success', allClearSuppressed: true };
        }

        // 1. Update the Visit Record for the audit trail (after the guard, so the scan sees clean data).
        // Skipped when forceNotify=true because handleResolvePost() has already done this.
        // __42_ B2: a PIN clear on an open visit row (has a due time) restores it and leaves it open.
        _stillMonitored = latestOpenVisit;
        handleWorkerPost(p);
    }

    // __43_ (F86-2): the All Clear goes out after the script lock is released (doPost path).
    const _acP = Object.assign({}, p), _acOpen = _stillMonitored, _acScope = _audience;
    _sendOrQueue_('allclear', function () { _sendAllClear_(_acP, _acOpen, _acScope); });
    return { status: "success" };
}

/**
 * __43_: All Clear to both contacts - ntfy first (Decision C), then email, then SMS. Waits (without the lock, up to
 * ALLCLEAR_WAIT_MS) while the checker is still sending this worker's ladder alerts, so it never arrives first.
 * stillMonitored (D2): the visit stays open, so the wording says contacts will be alerted again if needed.
 */
function _sendAllClear_(p, stillMonitored, scope) {
    _allClearWaitForLadder_(p['Worker Name']);
    // __45_ (F89-2): only the contacts who were alerted get the All Clear. 'primary' = standard tiers 1-3 only.
    const _acPrimaryOnly = scope === 'primary';
    if (_acPrimaryOnly) p = Object.assign({}, p, { 'Escalation Contact Number': '', 'Escalation Contact Phone': '',
                                                   'Escalation Contact Email': '', 'Escalation Contact Ntfy': '' });
    _audit_('allclear:sent', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey,
            'All Clear to ' + (_acPrimaryOnly ? 'the primary contact only (only they were alerted)' : 'both contacts'));

    // 2. Draft the Resolution Messages
    const subject    = `✅ ALL CLEAR — ${p['Worker Name']} is safe`;
    const workerName = p['Worker Name'] || 'The worker';
    const _acFirst = _firstName_(p['Worker Name']) || 'the worker', _acFirstC = _acFirst === 'the worker' ? 'The worker' : _acFirst;   // __73_ (Request B)
    const workerPhone = _formatPhoneDisplay(p['Worker Phone Number']);
    const resolvedAt  = _fmtLocal_(new Date(), "dd/MM/yyyy, h:mm:ss a");   // __47_ (R46)
    const workerPhoneTel2  = _cleanPhone((p['Worker Phone Number'] || '').toString()) || '';
    const workerPhoneLink2 = workerPhoneTel2
        ? `<a href="tel:${workerPhoneTel2}" style="color:inherit;font-weight:bold;text-decoration:none;">${_h_(workerPhone)}</a>`
        : `<strong>${_h_(workerPhone)}</strong>`;

    const buildAllClearHtml = (recipientName) => {
        const salutation = recipientName ? `Dear ${_h_(recipientName.split(' ')[0])},` : 'Dear Emergency Contact,';
        return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%">
      <tr><td style="background:#16a34a;color:#fff;padding:24px 28px;border-radius:8px 8px 0 0">
        <div style="font-size:11px;font-weight:bold;letter-spacing:3px;opacity:0.85;text-transform:uppercase;margin-bottom:6px">OTG Lone Worker Safety</div>
        <div style="font-size:22px;font-weight:bold">✅ ALL CLEAR — Worker is Safe</div>
      </td></tr>
      <tr><td style="background:#fff;padding:28px;border-radius:0 0 8px 8px">
        <p style="margin:0 0 20px">${salutation}</p>
        <p style="margin:0 0 20px"><strong>${_h_(workerName)}</strong> has been confirmed safe. The previous safety alert is now resolved. ${stillMonitored
            ? '<strong>' + _h_(_acFirstC + "'s") + ' visit is still being monitored, and you will be alerted again if ' + _h_(_acFirst) + ' does not check in on time.</strong>'
            : '<strong>No further action is required.</strong>'}</p>
        <table cellpadding="0" cellspacing="0" style="font-size:13px;color:#374151">
          <tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap">Worker:</td><td>${_h_(workerName)}</td></tr>
          <tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap">Phone:</td><td>${workerPhoneLink2}</td></tr>
          <tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap">Location:</td><td>${_h_(p['Location Name'] || 'Unknown')}</td></tr>
          <tr><td style="color:#6b7280;padding:4px 12px 4px 0;white-space:nowrap">Cleared at:</td><td>${resolvedAt}</td></tr>
        </table>
        <p style="margin:20px 0 0;font-size:13px;color:#6b7280">If you have any concerns, please contact ${_h_(_acFirst)} directly on ${workerPhoneLink2}.</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`;
    };

    // 5. ntfy push — All Clear notification to both contacts (__43_, Decision C: sent first)
    // Prefer Staff sheet topics (col H/I) — the same source used by triggerEscalation.
    // This is more reliable than the payload fields, which can be blank if state.worker
    // was partially restored on the worker device. Fall back to payload values if the
    // Staff lookup fails or returns empty strings.
    let allClearEmgNtfy = (p['Emergency Contact Ntfy'] || '').toString().trim();
    let allClearEscNtfy = (p['Escalation Contact Ntfy'] || '').toString().trim();
    try {
        const _ss = SpreadsheetApp.getActiveSpreadsheet();
        const _staffSheet = _ss.getSheetByName('Staff');
        if (_staffSheet) {
            const _staffData = _staffSheet.getDataRange().getValues();
            const _workerName = (p['Worker Name'] || '').toString().trim();
            for (let _j = 1; _j < _staffData.length; _j++) {
                if ((_staffData[_j][0] || '').toString().trim() === _workerName) {
                    const _sEmg = (_staffData[_j][7] || '').toString().trim(); // col H
                    const _sEsc = (_staffData[_j][8] || '').toString().trim(); // col I
                    if (_sEmg) allClearEmgNtfy = _sEmg;
                    if (_sEsc && !_acPrimaryOnly) allClearEscNtfy = _sEsc;   // __45_ (F89-2)
                    break;
                }
            }
        }
    } catch (_e) { console.warn('All Clear ntfy Staff lookup failed: ' + _e.toString()); }

    const allClearMsg = [
        `Worker: ${p['Worker Name'] || 'Unknown'} · ${workerPhone}`,   // __46_ (R38): formatted, leading 0 restored
        `Location: ${p['Location Name'] || 'Unknown'}`,
        `Cleared: ${resolvedAt}`,
        stillMonitored ? _acFirstC + "'s visit is still being monitored - you will be alerted again if " + _acFirst + ' does not check in on time.' : ''  // __43_ D2
    ].filter(Boolean).join('\n');

    const _acFails = [];   // __69_ (S177-T2): failed All Clear pushes, recorded after the last send
    [allClearEmgNtfy, allClearEscNtfy]
        .filter(t => t && t.trim())
        .forEach(topic => {
            const _ar = _sendNtfy(topic, `✅ ALL CLEAR — ${p['Worker Name'] || 'Worker'} is safe`, allClearMsg, 'default', 'white_check_mark,green_circle');
            if (!_ar || !_ar.ok) _acFails.push({ who: topic === allClearEmgNtfy ? 'primary' : 'escalation', r: _ar });
        });

    // 3. Dual-Contact Email — personalised salutation per recipient
    const contactPairs = [
        { email: p['Emergency Contact Email'],  name: p['Emergency Contact Name']  },
        { email: p['Escalation Contact Email'], name: p['Escalation Contact Name'] }
    ].filter(c => c.email && c.email.includes('@'));

    contactPairs.forEach(contact => {
        try {
            MailApp.sendEmail({ to: contact.email, subject, htmlBody: buildAllClearHtml(contact.name) });
        } catch (e) { console.error("All Clear email failed: " + e.toString()); }
    });
    
    // 4. Dual-Contact SMS
    if (CONFIG.SMS_PROVIDER && CONFIG.SMS_PROVIDER !== 'none' && !CONFIG.SMS_PROVIDER.includes('%%')) {
        const numbers = [
            p['Emergency Contact Number'] || p['Emergency Contact Phone'],
            p['Escalation Contact Number'] || p['Escalation Contact Phone']
        ].map(n => _cleanPhone(n)).filter(n => n);
        const allClearBody = `${subject.replace(/^✅\s*/, '').replace(/\s*—\s*/g, ' - ')}. Alert resolved.` + (stillMonitored ? ' Visit still being monitored.' : ''); // __43_ D2; __46_: no emoji in SMS
        numbers.forEach(num => { try { _sendSms_(num, allClearBody); } catch(e) { _logSmsResult_(num, allClearBody, e.toString(), true); } });
    }
    // __69_ (S177-T2): after the last send
    if (_acFails.length) _pushFailRecord_('allclearpush', workerName, _acFails, subject,
                                         { primary: /@/.test(String(p['Emergency Contact Email'] || '')), escalation: /@/.test(String(p['Escalation Contact Email'] || '')) });

    return { status: "success" };
}

/** __43_: wait (no lock held) while the checker's ladder alerts for this worker are still going out. Never throws. */
function _allClearWaitForLadder_(worker) {
    let cache;
    try { cache = CacheService.getScriptCache(); } catch (_) { return; }
    const k = _sendingKey_(worker);
    const t0 = Date.now();
    let n = 0, still = false;
    try {
        while (cache.get(k) === '1' && n < Math.ceil(ALLCLEAR_WAIT_MS / 500) && Date.now() - t0 < ALLCLEAR_WAIT_MS) {
            Utilities.sleep(500); n++;
        }
        still = cache.get(k) === '1';
    } catch (_) {}
    if (n > 0) _audit_('allclear:waited', worker, '', '', '', '', '', 'waited ' + (Date.now() - t0) +
                       'ms for the ladder alerts to finish' + (still ? ' - still sending, All Clear sent anyway' : ''));
}

/**
 * Serves a self-contained HTML page showing emergency procedure photos for a site.
 * Photos are fetched via DriveApp (no sign-in required from the viewer's side)
 * and embedded as base64 <img> tags. Returned as HtmlOutput via doGet.
 */
function getEmergencyProceduresViewer(siteName, companyName) {
    try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        const siteSheet = ss.getSheetByName('Sites');
        if (!siteSheet) return HtmlService.createHtmlOutput('<p>Sites tab not found.</p>');

        const data = siteSheet.getDataRange().getValues();
        const headers = data[0];
        const siteCol = headers.indexOf('Site Name');
        const compCol = headers.indexOf('Company Name');
        const procCol = headers.indexOf('Emergency Procedures');
        if (procCol === -1) return HtmlService.createHtmlOutput('<p>No Emergency Procedures column.</p>');

        let linksStr = '';
        for (let i = 1; i < data.length; i++) {
            const siteMatch = (data[i][siteCol] || '').toString().trim() === siteName.trim();
            const compMatch = !companyName || (data[i][compCol] || '').toString().trim() === companyName.trim();
            if (siteMatch && compMatch) {
                linksStr = (data[i][procCol] || '').toString().trim();
                break;
            }
        }

        if (!linksStr) return HtmlService.createHtmlOutput('<p style="font-family:sans-serif;color:#fff;background:#111;padding:24px">No procedures found for this site.</p>');

        const urls = linksStr.split(',').map(u => u.trim()).filter(u => u);
        const images = urls.map((url, idx) => {
            try {
                // Extract Drive file ID from URL — handles /file/d/ID/view and open?id=ID forms
                const match = url.match(/\/d\/([-\w]+)/) || url.match(/[?&]id=([-\w]+)/);
                if (!match) return `<p class="err">Photo ${idx + 1}: unrecognised URL format.</p>`;
                const blob = DriveApp.getFileById(match[1]).getBlob();
                const b64  = Utilities.base64Encode(blob.getBytes());
                const mime = blob.getContentType() || 'image/jpeg';
                return `<img src="data:${mime};base64,${b64}" alt="Procedure photo ${idx + 1}">`;
            } catch(e) {
                return `<p class="err">Photo ${idx + 1} could not be loaded: ${e.message}</p>`;
            }
        }).join('\n');

        const displayName = _escHtml(companyName ? companyName + ' — ' + siteName : siteName);

        const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Emergency Procedures</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #111; color: #fff; font-family: -apple-system, sans-serif; padding: 16px; }
    header { margin-bottom: 20px; }
    header h1 { font-size: 13px; font-weight: 900; text-transform: uppercase;
                letter-spacing: 3px; color: #ef4444; margin-bottom: 4px; }
    header p  { font-size: 14px; color: #d1d5db; font-weight: 600; }
    .photos img { width: 100%; display: block; border-radius: 10px;
                  margin-bottom: 14px; box-shadow: 0 2px 12px #0008; }
    .err { color: #f87171; font-size: 13px; padding: 8px 0; }
    footer { margin-top: 24px; font-size: 11px; color: #4b5563; text-align: center; }
  </style>
</head>
<body>
  <header>
    <h1>🛡️ Emergency Procedures</h1>
    <p>${displayName}</p>
  </header>
  <div class="photos">
    ${images}
  </div>
  <footer>OTG AppSuite &mdash; Site Safety Documentation</footer>
</body>
</html>`;

        return HtmlService.createHtmlOutput(html)
            .setTitle('Emergency Procedures')
            .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);

    } catch(err) {
        return HtmlService.createHtmlOutput('<p style="font-family:sans-serif;padding:24px;color:#f87171">Error: ' + err.toString() + '</p>');
    }
}

/** Minimal HTML-escape for values inserted into GAS HtmlOutput strings. */
function _escHtml(str) {
    return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
// ==========================================
// __38_ AUDIT TRAIL + CRITICAL TIMING LADDER MEMORY (session 76, F74-1)
// ==========================================

/** Short id shared by every audit row written by one execution. */
function _auditExecId_() {
    if (!_AUDIT_EXEC) {
        try { _AUDIT_EXEC = Utilities.getUuid().substring(0, 8); }
        catch (_) { _AUDIT_EXEC = String(Date.now()).slice(-8); }
    }
    return _AUDIT_EXEC;
}

/**
 * Append one row to the hidden 'Audit' sheet (created on first use).
 * NEVER throws - a logging failure must never block a sheet write or an alert.
 */
function _audit_(source, worker, row, kBefore, kAfter, incoming, key, note) {
    try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        let sh = ss.getSheetByName(AUDIT_SHEET_NAME);
        if (!sh) {
            sh = ss.insertSheet(AUDIT_SHEET_NAME);
            sh.appendRow(['Time (UTC)', 'Execution', 'Source', 'Worker', 'Visits Row', 'Col K Before',
                          'Col K After', 'Incoming Status', 'Idempotency Key', 'Note', AUDIT_LOCAL_HEADER]);
            sh.setFrozenRows(1);
            try { sh.hideSheet(); } catch (_) {}
            _LOCAL_HDR_DONE.audit = true;
        }
        if (!_LOCAL_HDR_DONE.audit) {   // __47_ (R47): an Audit tab made before __47_ gets the header once
            _LOCAL_HDR_DONE.audit = true;
            const hc = sh.getRange(1, 11);
            if (!String(hc.getValue() || '').trim()) hc.setValue(AUDIT_LOCAL_HEADER);
        }
        const _aNow = new Date();
        let n = String(note || '');
        if (_AUDIT_LOCKWAIT_MS !== null) n = (n ? n + ' | ' : '') + 'lockWait=' + _AUDIT_LOCKWAIT_MS + 'ms';
        if (_AUDIT_CTX) n = (n ? n + ' | ' : '') + _AUDIT_CTX;   // __43_ (F86-7)
        n = (n ? n + ' | ' : '') + 'build=' + TEMPLATE_BUILD;   // __41_: shows which template wrote the row
        sh.appendRow(_cellRow_([   // __58_ (S3-5): an Audit row copies the status and name as sent
            _aNow.toISOString(), _txt_(_auditExecId_()), String(source || ''), String(worker || ''),
            row || '', kBefore == null ? '' : String(kBefore), kAfter == null ? '' : String(kAfter),
            String(incoming || ''), _txt_(String(key || '')), n,   // __45_ (item 9 / F83-5): ids stay text
            _localCell_(_aNow)                                     // __47_ (R47): Time (local)
        ]));
    } catch (e) {
        try { console.warn('[audit] write failed: ' + e); } catch (_) {}
    }
}

/**
 * __50_ (R62): keep the Audit sheet within BOTH limits - rows newer than AUDIT_KEEP_DAYS days AND at most AUDIT_MAX_ROWS rows
 * (Settings tab; whichever limit is reached first). Oldest rows are at the top (appended in time order), so the rows
 * removed are rows 2..n+1. The age scan stops at the first row that is new enough or whose time cannot be read (never
 * removes a row it cannot date by age). The newest row always stays (Sheets cannot delete every non-frozen row).
 * Never throws. Returns { ok, removed, byAge, byRows, kept, keepDays, maxRows, note }.
 */
function _auditTrim_() {
    const r = { ok: true, removed: 0, byAge: 0, byRows: 0, kept: 0, keepDays: null, maxRows: null, note: '' };
    try {
        const set = _settings_();
        r.keepDays = set.auditKeepDays; r.maxRows = set.auditMaxRows;
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(AUDIT_SHEET_NAME);
        if (!sh) { r.note = 'no Audit tab yet'; return r; }
        const total = Math.max(0, sh.getLastRow() - 1);
        if (total < 2) { r.kept = total; r.note = 'nothing to trim (' + total + ' row' + (total === 1 ? '' : 's') + ')'; return r; }
        const cutoff = Date.now() - r.keepDays * 86400000;
        const col = sh.getRange(2, 1, total, 1).getValues();
        let byAge = 0;
        while (byAge < total) {
            const t = _lastHeardMs_(col[byAge][0]);
            if (t === null || t >= cutoff) break;
            byAge++;
        }
        const byRows = Math.max(0, total - r.maxRows);
        const n = Math.min(total - 1, Math.max(byAge, byRows));
        if (n > 0) sh.deleteRows(2, n);
        r.byAge = byAge; r.byRows = byRows; r.removed = Math.max(0, n); r.kept = total - r.removed;
        r.note = 'removed ' + r.removed + ' row(s) (older than ' + r.keepDays + ' days: ' + byAge + '; over the ' + r.maxRows +
                 '-row limit: ' + byRows + '), ' + r.kept + ' kept';
    } catch (e) {
        r.ok = false; r.note = 'trim failed: ' + String(e).substring(0, 150);
        try { console.warn('[audit] ' + r.note); } catch (_) {}
    }
    return r;
}

/** __50_ (R62): the daily trim plus one Audit row saying what it did. Never throws. */
function _auditTrimStep_() {
    const r = _auditTrim_();
    _audit_(r.ok ? 'audit:trim' : 'audit:trim-FAILED', '', '', '', '', '', '', r.note);
    return r;
}

/** __50_ (R62): the Health email cell for the Audit trail. */
function _auditTrimHtml_(t) {
    try {
        const set = _settings_();
        const n = function (v) { return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
        let h = 'Keeps <strong>' + set.auditKeepDays + ' days or ' + n(set.auditMaxRows) + ' rows</strong>, whichever limit is reached first. ' +
                'It is a debugging trail - Visits and Forms are the permanent records.';
        if (t) h += '<br><span style="font-size:11px;color:' + (t.ok ? '#888' : '#c0392b') + '">' + _escHtml(t.ok ? 'This run: ' + t.note : t.note) + '</span>';
        return h;
    } catch (e) { return 'unavailable'; }
}

/** Critical Timing ladder step shown in a col K status: 0 none, 1 BREACH, 2 REPEAT, 3 FINAL NOTICE. */
function _ladderStepFromStatus_(status) {
    const s = String(status || '').toUpperCase();
    if (s.includes('CRITICAL TIMING FINAL NOTICE')) return 3;
    if (s.includes('CRITICAL TIMING REPEAT'))       return 2;
    if (s.includes('CRITICAL TIMING BREACH'))       return 1;
    return 0;
}

/**
 * Ladder step recorded in col AA for THIS due time, or 0.
 * Col AA format: "<due ISO>|<step>|<label>", e.g. "2026-10-15T03:16:30.000Z|3|FINAL NOTICE".
 * An entry for a different due time (the visit was extended) counts as 0.
 */
function _ladderMemRead_(raw, dueIso) {
    return _ladderMemInfo_(raw, dueIso).step;
}

/**
 * __42_ (B1): what col AA holds. has = any entry at all (a legacy row has none);
 * same = the entry is for THIS due time; step = 1-4 when same, else 0.
 */
function _ladderMemInfo_(raw, dueIso) {
    const s = String(raw || '').trim();
    if (!s) return { has: false, same: false, step: 0, claimMs: null, sent: true, resend: false };
    const parts = s.split('|');
    const same = parts.length >= 2 && parts[0] === dueIso;
    const n = same ? parseInt(parts[1], 10) : 0;
    // __43_: optional fields after the label - claim time (ISO), then 'RESEND' and/or 'SENT'. An entry with no claim
    // time was written before __43_: treated as sent, never re-sent.
    const cms = parts.length >= 4 ? new Date(parts[3]).getTime() : NaN;
    const claimMs = isNaN(cms) ? null : cms;
    const tags = parts.slice(4);
    return { has: true, same: same, step: (n >= 1 && n <= 4) ? n : 0, claimMs: claimMs,
             sent: claimMs === null || tags.indexOf('SENT') > -1, resend: tags.indexOf('RESEND') > -1 };
}

/** __43_: should this claimed step be re-sent? Only once, only 3+ minutes after an unconfirmed claim for this due time. */
function _ladderResendDue_(mem, nowMs) {
    return !!(mem && mem.same && mem.step >= 1 && !mem.sent && !mem.resend && mem.claimMs !== null &&
              nowMs - mem.claimMs >= LADDER_RESEND_AFTER_MS);
}

/**
 * __43_: mark a claim '|SENT' once its alerts have gone. Call with the script lock held. Writes only if the row still
 * belongs to the worker and col AA still holds exactly the value this run claimed (the archive can move rows; a newer
 * claim must not be marked by an older send).
 */
function _ladderMarkSent_(sheet, s) {
    try {
        if (!s || !s.claimVal || !s.rowNum) return false;
        const w = String(sheet.getRange(s.rowNum, 3).getValue() || '');
        const cur = String(sheet.getRange(s.rowNum, LADDER_MEM_COL).getValue() || '');
        if (w !== String(s.worker) || cur !== s.claimVal) {
            _audit_('ladder:mark-skipped', s.worker, s.rowNum, '', '', '', '', 'col AA changed since the claim ("' + cur + '") - not marked');
            return false;
        }
        sheet.getRange(s.rowNum, LADDER_MEM_COL).setValue(cur + '|SENT');
        return true;
    } catch (e) {
        _audit_('ladder:mark-FAILED', s && s.worker, s && s.rowNum, '', '', '', '', String(e).substring(0, 200));
        return false;
    }
}

/** __42_ (B1): standard ladder step shown in a legacy col K: 0 none, 1 15MIN ... 4 60MIN/EMERGENCY. */
function _ladderStepFromStdStatus_(status) {
    const s = String(status || '').toUpperCase();
    if (s.includes('60MIN') || s.includes('EMERGENCY')) return 4;
    if (s.includes('45MIN')) return 3;
    if (s.includes('30MIN')) return 2;
    if (s.includes('15MIN')) return 1;
    return 0;
}

/**
 * __42_ (B1): has the Critical Timing ladder started for this row's due time?
 * True if col K shows a CRITICAL TIMING step OR col AA holds step 1+ for this due time.
 * (Col K alone stops being enough once it can be restored or hold PANIC/DURESS.)
 */
function _ladderStartedFor_(colK, colAA, dueRaw) {
    if (String(colK || '').toUpperCase().includes('CRITICAL TIMING')) return true;
    const due = new Date(dueRaw);
    if (!dueRaw || isNaN(due.getTime())) return false;
    const mem = _ladderMemInfo_(colAA, due.toISOString());
    return mem.same && mem.step >= 1;
}

/** __42_ B4: do two due-time values name the same moment (within 1 s)? Empty or unreadable = no. */
function _sameDue_(a, b) {
    if (!a || !b) return false;
    const x = new Date(a), y = new Date(b);
    if (isNaN(x.getTime()) || isNaN(y.getTime())) return false;
    return Math.abs(x.getTime() - y.getTime()) <= 1000;
}

/** __42_: how many columns to read so col AA is included, without reading past the sheet edge. */
function _readWidth_(sheet) {
    let max = WELFARE_MEM_COL;
    try { max = sheet.getMaxColumns(); } catch (_) {}
    return Math.max(21, Math.min(WELFARE_MEM_COL, max));   // __50_: through col AE (welfare) - was col AA
}

/**
 * Claim a ladder step in col AA BEFORE its alerts are sent, then flush so the
 * claim is committed even if the alert sends run long. Never throws: a failed
 * claim is logged and the caller still sends (a duplicate beats a missed alert).
 */
function _ladderMemClaim_(sheet, rowNum, dueDate, step, source, worker, labels, isResend) {
    try {
        const d = (dueDate instanceof Date) ? dueDate : new Date(dueDate);
        if (isNaN(d.getTime())) throw new Error('unreadable due time');
        const hdr = sheet.getRange(1, LADDER_MEM_COL);
        if (!String(hdr.getValue() || '').trim()) hdr.setValue(LADDER_MEM_HEADER);
        const _lbl = (labels || LADDER_STEP_LABELS)[step - 1] || ('STEP ' + step);   // __42_: per ladder type
        // __43_: + claim time (and RESEND on a re-send); '|SENT' is appended once the alerts have gone.
        const val = d.toISOString() + '|' + step + '|' + _lbl + '|' + new Date().toISOString() + (isResend ? '|RESEND' : '');
        sheet.getRange(rowNum, LADDER_MEM_COL).setValue(val);
        SpreadsheetApp.flush();
        _audit_(source + ':claim', worker, rowNum, '', '', '', '', 'col AA = ' + val);
        return val;
    } catch (e) {
        _audit_(source + ':claim-FAILED', worker, rowNum, '', '', '', '',
                String(e).substring(0, 200) + ' - alert still sent');
        return '';
    }
}

/**
 * Simple trigger: records edits to col K (Alarm Status) and col AA (Escalation
 * Memory) on the Visits sheet made in the Sheets UI or app. Google fires simple
 * onEdit triggers ONLY for user edits - never for edits made by this script - so
 * any row logged here was NOT written by the backend.
 */
function onEdit(e) {
    try {
        if (!e || !e.range) return;
        const sh = e.range.getSheet();
        if (sh.getName() !== 'Visits') return;
        const c1 = e.range.getColumn();
        const c2 = e.range.getLastColumn();
        const touchesK  = 11 >= c1 && 11 <= c2;
        const touchesAA = LADDER_MEM_COL >= c1 && LADDER_MEM_COL <= c2;
        if (!touchesK && !touchesAA) return;
        const single = e.range.getNumRows() === 1 && c1 === c2;
        const row = e.range.getRow();
        let worker = '';
        try { worker = String(sh.getRange(row, 3).getValue() || ''); } catch (_) {}
        let who = '';
        try { who = (e.user && e.user.getEmail) ? e.user.getEmail() : ''; } catch (_) {}
        _audit_('onEdit (NOT the backend)', worker, row,
                single ? (e.oldValue === undefined ? '(blank or unknown)' : e.oldValue) : '(multi-cell edit)',
                single ? (e.value === undefined ? '(blank or unknown)' : e.value) : '(multi-cell edit)',
                '', '', 'range ' + e.range.getA1Notation() + (who ? ' by ' + who : ''));
    } catch (_) { /* must never interfere with editing */ }
}

// ==========================================
// __46_ HELPERS (session 92): alert wording and ntfy buttons
/** __46_ (R36): a due time (ISO string or Date from col U / the phone) as a Date, or null if unreadable. */
function _alertDue_(v) {
    if (v === null || v === undefined || v === '') return null;
    const d = (v instanceof Date) ? v : new Date(v);
    return isNaN(d.getTime()) ? null : d;
}
/** __46_: "AM"/"PM" from Utilities.formatDate as "am"/"pm" (Russell prefers am/pm). */
function _ampm_(s) { return String(s).replace(/\bAM\b/, 'am').replace(/\bPM\b/, 'pm'); }
/** __46_ (R36): a clock time for alert text, e.g. "2:30 pm"; "2:30 pm on Mon 19 Oct" when not today. '' on failure. */
function _clockText_(d) {
    try {
        const tz = CONFIG.TIMEZONE;
        let t = _ampm_(Utilities.formatDate(d, tz, 'h:mm a'));
        if (Utilities.formatDate(d, tz, 'yyyy-MM-dd') !== Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd')) {
            t += ' on ' + Utilities.formatDate(d, tz, 'EEE d MMM');
        }
        return t;
    } catch (_) { return ''; }
}
// __47_ HELPERS (session 94): local time (R46, R47), last-seen time and site position (R51)
/** __47_ (R46): a time people read, in local time with am/pm (pattern uses Utilities.formatDate tokens). '' on failure. */
function _fmtLocal_(d, pattern) {
    try {
        const x = (Object.prototype.toString.call(d) === '[object Date]') ? d : new Date(d);
        if (isNaN(x.getTime())) return '';
        return _ampm_(Utilities.formatDate(x, CONFIG.TIMEZONE, pattern));
    } catch (_) { return ''; }
}
/** __47_ (R47): "22 Oct 2026, 3:16 pm". */
function _localStamp_(d) { return _fmtLocal_(d, 'd MMM yyyy, h:mm a'); }
/** __47_ (R47): the same as a text cell - the apostrophe stops Sheets turning it into a date shown in its own format. */
function _localCell_(d) { const t = _localStamp_(d); return t ? "'" + t : ''; }
/** __47_ (R47): Visits col AC "Last Update (local)", written next to every col A write. Display only. Never throws. */
function _localColSet_(sheet, rowNum, d) {
    try {
        if (!sheet || !rowNum) return;
        if (sheet.getMaxColumns() < LOCAL_UPDATE_COL) sheet.insertColumnsAfter(sheet.getMaxColumns(), LOCAL_UPDATE_COL - sheet.getMaxColumns());
        if (!_LOCAL_HDR_DONE.visits) {
            _LOCAL_HDR_DONE.visits = true;
            const hc = sheet.getRange(1, LOCAL_UPDATE_COL);
            if (!String(hc.getValue() || '').trim()) hc.setValue(LOCAL_UPDATE_HEADER);
        }
        sheet.getRange(rowNum, LOCAL_UPDATE_COL).setValue(_localCell_(d));
    } catch (e) {
        _audit_('localTime:FAILED', '', rowNum, '', '', '', '', String(e).substring(0, 200));
    }
}
/** __47_ (R51): a GPS time (col P: a Date or ISO text) as a Date, or null. A phone's locale text is not trusted. */
function _gpsTime_(v) {
    if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : v;
    const t = String(v == null ? '' : v).trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) return null;
    const d = new Date(t);
    return isNaN(d.getTime()) ? null : d;
}
/** __47_ (R51): "7:53 pm (31 min ago)" - the clock time and how long ago. */
function _seenText_(d) {
    const t = _clockText_(d);
    if (!t) return '';
    const m = Math.floor((new Date().getTime() - d.getTime()) / 60000);
    if (m < 1) return t + ' (just now)';
    if (m < 60) return t + ' (' + m + ' min ago)';
    const h = Math.floor(m / 60), r = m % 60;
    return t + ' (' + h + ' h' + (r ? ' ' + r + ' min' : '') + ' ago)';
}
/**
 * __47_ (R51, option d): the stored position of a named site (Sites col M), or null. The Visits row holds the site as
 * "Company - Site" when the site has a company (the worker app's buildPayload), so both forms are matched.
 */
function _siteCoords_(locName) {
    try {
        const name = String(locName || '').trim();
        if (!name) return null;
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Sites');
        if (!sh || sh.getLastRow() < 2) return null;
        const data = sh.getRange(2, 1, sh.getLastRow() - 1, 13).getValues();
        for (let i = 0; i < data.length; i++) {
            const site = String(data[i][3] || '').trim(), co = String(data[i][2] || '').trim();
            if (!site || !(name === site || (co && name === co + ' - ' + site))) continue;
            const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(data[i][12] || ''));
            if (!m) return null;
            const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
            if (Math.abs(lat) <= 0.001 || Math.abs(lng) <= 0.001 || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
            return { lat: lat, lng: lng };
        }
    } catch (e) { console.warn('[R51] site position lookup failed: ' + e); }
    return null;
}
/** __46_ (R40): an ntfy Actions label as an RFC 2047 encoded word(Russell's design choice E); plain ASCII on failure. */
function _ntfyLabel_(label, asciiFallback) {
    try {
        const b64 = Utilities.base64Encode(label, Utilities.Charset.UTF_8);
        if (!b64 || /[,;]/.test(b64)) return asciiFallback;
        return '=?UTF-8?B?' + b64 + '?=';
    } catch (_) { return asciiFallback; }
}
/**
 * __46_ (R39): the GPS for a Forms row. The post's own fix when it has one; otherwise the Visits row's last known
 * position (col O), labelled "Last known GPS: ..."; otherwise blank. "0,0" is the phone's no-fix fallback, never a place.
 */
function _formsGps_(sheet, rowNum, p) {
    const noFix = v => { const c = String(v || '').replace(/\s+/g, ''); return !c || /^0(\.0+)?,0(\.0+)?$/.test(c); };
    const own = String((p && p['Last Known GPS']) || '').trim();
    if (!noFix(own)) return own;
    try {
        if (sheet && rowNum) {
            const v = String(sheet.getRange(rowNum, 15).getValue() || '').trim();   // col O: Last Known GPS
            if (!noFix(v)) return 'Last known GPS: ' + v;
        }
    } catch (e) { console.warn('[forms] last-known GPS lookup failed: ' + e); }
    return '';
}

// __41_ JOB HEARTBEATS, BUILD STAMP AND TRIGGER HEALTH (session 80, Layer 2)
// ==========================================
// Why: a trigger that stops, or a job that quietly does nothing, looked identical to a healthy one.
// Each background job now records its own last success and last failure in script properties
// (NOT the Executions log: reading that from inside the script needs the Apps Script API and a
// new OAuth scope, which is exactly what blocked the archive). The daily Health email judges
// each job against how often it should succeed. checkOverdueVisits() is NOT tracked here: it is
// watched from outside by Healthchecks.io (Layer 1), and no property is written on the minute run.

/** Stamp of the template file itself (CONFIG.VERSION is injected by the Factory and can differ). */
const TEMPLATE_BUILD = 'backend__73_';

/**
 * How often each background job should succeed. maxHours is how late counts as STALE.
 * Google does not let a script read a trigger's schedule, so these are set here: if an
 * installation runs a job on a different schedule, change the number for that job.
 */
const JOB_CADENCE = {
    cleanupPrivateSentNotes: { label: 'Private note sweep',    every: 'hourly',  maxHours: 3 },
    sendHealthEmail:         { label: 'Daily health email',    every: 'daily',   maxHours: 26 },
    geocodeSiteLocations:    { label: 'Site GPS geocoder',     every: 'weekly',  maxHours: 8 * 24 },
    sendWeeklySummary:       { label: 'Weekly safety summary', every: 'weekly',  maxHours: 8 * 24 },
    archiveOldData:          { label: 'Visit archiver',        every: 'monthly', maxHours: 32 * 24 }
};

/** Record one job outcome. Value is "<ISO time>|<detail>". Never throws. */
function _jobMark_(name, ok, detail) {
    try {
        const d = String(detail == null ? '' : detail).replace(/\|/g, '/').substring(0, 200);
        const nowIso = new Date().toISOString();
        if (!sp.getProperty('JOB_TRACKING_SINCE')) sp.setProperty('JOB_TRACKING_SINCE', nowIso + '|');
        sp.setProperty('JOB_' + name + (ok ? '_OK' : '_FAIL'), nowIso + '|' + d);
    } catch (e) {
        try { console.warn('[job] could not record ' + name + ': ' + e); } catch (_) {}
    }
}

/**
 * Run a job and record the outcome. A throw is recorded, then re-thrown, so Google's own
 * failure emails (Layer 3) still fire exactly as before. fn may return { __jobSkip: 'reason' }
 * (the run did not happen: recorded as a failure) or { __jobNote: 'text' }; noteFn(result)
 * can supply the note instead. The result is passed back unchanged.
 */
function _jobRun_(name, fn, noteFn) {
    let r;
    try {
        r = fn();
    } catch (e) {
        _jobMark_(name, false, (e && e.message) ? e.message : e);
        throw e;
    }
    if (r && r.__jobSkip) { _jobMark_(name, false, r.__jobSkip); return r; }
    let note = '';
    try { note = noteFn ? noteFn(r) : ((r && r.__jobNote) || ''); } catch (_) {}
    _jobMark_(name, true, note);
    return r;
}

/** Split a stored "<ISO>|<detail>" value. Returns null when absent or unreadable. */
function _jobParse_(raw) {
    if (!raw) return null;
    const s = String(raw);
    const i = s.indexOf('|');
    const iso = i < 0 ? s : s.substring(0, i);
    const t = new Date(iso);
    if (isNaN(t.getTime())) return null;
    return { time: t, detail: i < 0 ? '' : s.substring(i + 1) };
}

/**
 * Judge every tracked job. Returns [{ fn, label, every, status, ageHours, lastOk, lastFail, note }].
 * status: OK | STALE | NEVER | FAILED | WAITING (tracking began less than one cadence ago).
 * FAILED = the most recent run failed or did not happen, and it is newer than the last success.
 */
function _jobStatuses_(now) {
    let since = _jobParse_(sp.getProperty('JOB_TRACKING_SINCE'));
    if (!since) {
        try { sp.setProperty('JOB_TRACKING_SINCE', now.toISOString() + '|'); } catch (_) {}
        since = { time: now, detail: '' };
    }
    return Object.keys(JOB_CADENCE).map(function (fn) {
        const c    = JOB_CADENCE[fn];
        const ok   = _jobParse_(sp.getProperty('JOB_' + fn + '_OK'));
        const fail = _jobParse_(sp.getProperty('JOB_' + fn + '_FAIL'));
        const ageHours = ok ? (now - ok.time) / 3600000 : null;
        let status;
        if (fail && (!ok || fail.time >= ok.time)) status = 'FAILED';   // a tie counts as failed (the alarming answer)
        else if (ok && ageHours <= c.maxHours)     status = 'OK';
        else if (ok)                               status = 'STALE';
        else if ((now - since.time) / 3600000 <= c.maxHours) status = 'WAITING';
        else                                       status = 'NEVER';
        return { fn: fn, label: c.label, every: c.every, status: status, ageHours: ageHours,
                 lastOk: ok, lastFail: fail, note: ok ? ok.detail : '' };
    });
}

/** Human wording for an age in hours, e.g. "5 min", "3.2 h", "4 days". */
function _jobAgeText_(h) {
    if (h == null) return '';
    if (h < 1)  return Math.max(0, Math.round(h * 60)) + ' min';
    if (h < 48) return (Math.round(h * 10) / 10) + ' h';
    return Math.round(h / 24) + ' days';
}

/** One diagnostics-style line for a job status (used by the Health email and runDiagnostics). */
function _jobDescribe_(j, tz) {
    const fmt = function (d) { return _ampm_(Utilities.formatDate(d, tz, 'dd MMM, h:mm a')); };   // __47_ (R46)
    switch (j.status) {
        case 'OK':
            return 'Last success ' + fmt(j.lastOk.time) + ' (' + _jobAgeText_(j.ageHours) + ' ago)' +
                   (j.note ? ' - ' + j.note : '');
        case 'STALE':
            return 'NO SUCCESS for ' + _jobAgeText_(j.ageHours) + ' (last ' + fmt(j.lastOk.time) +
                   '). Expected ' + j.every + '. Check the Triggers list and the Executions log.';
        case 'FAILED':
            return 'LAST RUN FAILED ' + fmt(j.lastFail.time) + ': ' + (j.lastFail.detail || 'no detail') +
                   (j.lastOk ? ' (last success ' + fmt(j.lastOk.time) + ')' : ' (no success recorded yet)');
        case 'NEVER':
            return 'NO SUCCESS recorded since tracking began. Expected ' + j.every +
                   '. Is the trigger installed? Run the function once by hand.';
        default:
            return 'Waiting for the first run since tracking began (expected ' + j.every + ').';
    }
}

/**
 * Does a top-level function with this name exist in the script? Returns true / false, or
 * null when this runtime cannot tell (so a limit of the check is never reported as a fault).
 */
function _fnExists_(name) {
    try {
        const g = (typeof globalThis !== 'undefined') ? globalThis : this;
        if (!g) return null;
        // Self-test: a function we know exists must be found, or the check is not trustworthy here.
        if (typeof g['_fnExists_'] !== 'function') return null;
        return typeof g[name] === 'function';
    } catch (e) { return null; }
}

/**
 * Age of the last escalation-engine (checkOverdueVisits) run, from LAST_TRIGGER_TIME.
 * Returns { ageMin, level } where level is 'OK' (<= 5 min), 'WARN' (<= 10 min), 'STALE' (> 10 min)
 * or 'NEVER'. Reads one property; writes nothing.
 */
function _engineAge_(now) {
    const raw = sp.getProperty('LAST_TRIGGER_TIME');
    const t = raw ? new Date(raw) : null;
    if (!t || isNaN(t.getTime())) return { ageMin: null, level: 'NEVER', time: null };
    const ageMin = (now - t) / 60000;
    return { ageMin: ageMin, time: t, level: ageMin <= 5 ? 'OK' : ageMin <= 10 ? 'WARN' : 'STALE' };
}

// ==========================================
// __44_ ALL CLEAR GUARD, FORMS TAB, VISIT ID, LOGGING (session 90)
// ==========================================

/**
 * F87-4: were this row's contacts actually alerted? A Visits row (array, col A = index 0).
 * Yes when col AA holds a ladder step for the row's CURRENT due time (standard or Critical, claimed before send),
 * or col K holds PANIC/SOS/DURESS/EMERGENCY (doPost alerts at once; EMERGENCY is a ladder step or the bridge),
 * a legacy 'OVERDUE - ' tier (pre-__42_ rows), or an OVERDUE ALARM on a Critical Timing row (bridged to the contacts).
 * A plain OVERDUE pulse or a standard OVERDUE ALARM alerts nobody (the checker owns standard escalation).
 */
function _contactsAlerted_(row) { return _alertAudience_(row) !== 'none'; }

/**
 * __45_ (F89-2): WHO was alerted for this row's current due time - 'none', 'primary' or 'both'. Same evidence as
 * _contactsAlerted_ (what was sent), plus which ladder sent it. Standard tiers 1-3 (col AA label 15MIN/30MIN/45MIN, or a
 * legacy 'OVERDUE - ' tier in col K) reach the primary contact only; tier 4, every Critical Timing step, the Critical
 * bridge and PANIC/SOS/DURESS/EMERGENCY reach both. The widest audience wins.
 */
function _alertAudience_(row) {
    if (!row) return 'none';
    const st = String(row[10] || '').toUpperCase();
    if (_alarmRank_(st) >= 3) return 'both';
    if (st.includes('OVERDUE ALARM') && String(row[11] || '').includes('[CRITICAL_TIMING]')) return 'both';
    let aud = st.includes('OVERDUE - ') ? 'primary' : 'none';
    const raw = String(row[LADDER_MEM_COL - 1] || '');
    const keys = [];
    const dueRaw = row[20];
    const due = new Date(dueRaw);
    if (dueRaw && !isNaN(due.getTime())) keys.push(due.toISOString());
    const wf = _welfareActive_(row);              // __50_ (R03): a welfare escalation keys col AA to its effective due time
    if (wf) keys.push(wf.effIso);
    for (let i = 0; i < keys.length; i++) {
        const mem = _ladderMemInfo_(raw, keys[i]);
        if (mem.same && mem.step >= 1) {
            const isStd = LADDER_STD_LABELS.indexOf(String(raw.split('|')[2] || '').trim()) > -1;
            if (!isStd || mem.step >= 4) return 'both';
            aud = 'primary';
        }
    }
    return aud;
}

/** __45_ (F89-3): the grace period in minutes, read as the phone reads it (parseInt, < 1 or unreadable -> 15). */
function _graceMinutes_() {
    const n = parseInt(String(CONFIG.ESCALATION_MINUTES), 10);
    return (n >= 1) ? n : 15;
}

/** __45_ (F89-4): true when due time a is more than 1 s earlier than due time b (both readable). */
function _isEarlierDue_(a, b) {
    if (!a || !b) return false;
    const x = new Date(a), y = new Date(b);
    if (isNaN(x.getTime()) || isNaN(y.getTime())) return false;
    return x.getTime() < y.getTime() - 1000;
}

/** __45_ (item 9 / F83-5): Sheets turns a numeric-looking string (12345678, 1234e567) into a number; an apostrophe keeps it text. */
function _txt_(v) {
    const s = String(v == null ? '' : v);
    return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s.trim()) ? "'" + s : s;
}

/** F88-5a: posts whose doPost:sends row is always written (alarm family). Routine posts are not (log volume). */
function _isAlarmFamilyPost_(p) {
    if (!p) return false;
    if (p.action === 'notifySafety' || p.action === 'resolve') return true;
    const s = String(p['Alarm Status'] || '').toUpperCase();
    return s.includes('ALARM_GPS_PULSE') || s.includes('USER_SAFE') || _alarmRank_(s) >= 2;
}

/**
 * Decision A / item 2: is this post a form record for the Forms tab? Returns null (normal Visits path) or
 * { status, rowNum, link } where rowNum is the Visits row it belongs to (null = unlinked).
 * Read-only. Looks at the worker's latest row only (PRE_VISIT / DATA_ENTRY_ONLY records skipped), as handleWorkerPost does.
 */
function _formRouteFor_(sheet, workerName, p) {
    const st = String((p && p['Alarm Status']) || '').trim().toUpperCase();
    const always = FORM_ALWAYS_STATUSES.indexOf(st) > -1;
    const ifOpen = FORM_IF_OPEN_STATUSES.indexOf(st) > -1;
    if (!always && !ifOpen) return null;
    let latest = null;
    try {
        const _lrF = sheet ? _latestRowFor_(sheet, workerName) : null;   // __59_ (P2-8): the shared row finder
        if (_lrF) {
            const s = _lrF.status;
            const closed = s.includes('DEPARTED') || s.includes('COMPLETED') || s.includes('USER_SAFE');
            latest = { rowNum: _lrF.row, open: !closed, due: _lrF.due };
        }
    } catch (e) { console.warn('[forms] latest-row lookup failed: ' + e); }
    if (ifOpen && !(latest && latest.open)) return null;   // no visit running: the record row in Visits, as before
    if (latest && latest.open) return { status: st, rowNum: latest.rowNum, link: 'open visit' };
    if (latest && _sameDue_(p['Anticipated Departure Time'], latest.due)) return { status: st, rowNum: latest.rowNum, link: 'closed visit (same due time)' };
    return { status: st, rowNum: null, link: 'none' };
}

/** Decision A: append one Forms row. Never writes the trip row (except a missing Visit ID in col AB). */
function _formsRecord_(ss, sheet, p, route, notes, distance, sig, p1, p2, p3, p4, ledger) {
    const workerName = p['Worker Name'];
    const visitId = (route.rowNum && sheet) ? _visitIdGet_(sheet, route.rowNum, true) : '';
    const fsh = _formsSheet_(ss);   // __45_: shared with the archive (header on create)
    const _fNow = new Date();
    fsh.appendRow(_cellRow_([_fNow.toISOString(), workerName, p['Template Name'] || '', route.status, _txt_(visitId), route.rowNum || '', route.link,
                   p['Visit Report Data'] || '', notes || '', (distance === '' || distance === null || distance === undefined) ? '' : distance,
                   sig || '', p1 || '', p2 || '', p3 || '', p4 || '', _formsGps_(sheet, route.rowNum, p), _txt_(p.idempotencyKey || ''), p['Worker Build'] || '',
                   _localCell_(_fNow)]));   // __47_ (R47): Received (local); __58_ (S3-5)
    _audit_(ledger ? 'handleWorkerPost:form-ledger' : 'handleWorkerPost:form', workerName, route.rowNum || '', '', '', p['Alarm Status'], p.idempotencyKey,
            (ledger ? 'report also recorded in Forms tab row ' : 'form recorded in Forms tab row ') + fsh.getLastRow() + ' (' + route.link +
            (visitId ? ', Visit ID ' + visitId : '') + ')' + (ledger ? ' - Visits row written as before' : ' - trip row not written'));
}

/** __45_: the Forms tab, created with its header row if missing. */
function _formsSheet_(ss) {
    let fsh = ss.getSheetByName(FORMS_SHEET_NAME);
    if (!fsh) {
        fsh = ss.insertSheet(FORMS_SHEET_NAME);
        fsh.appendRow(FORMS_HEADERS.slice());
        try { fsh.setFrozenRows(1); } catch (_) {}
        _LOCAL_HDR_DONE.forms = true;
    }
    if (!_LOCAL_HDR_DONE.forms) {   // __47_ (R47): a Forms tab made before __47_ gets the new header cell once
        _LOCAL_HDR_DONE.forms = true;
        try {
            _sheetFitCols_(fsh, FORMS_HEADERS.length);
            const hc = fsh.getRange(1, FORMS_HEADERS.length);
            if (!String(hc.getValue() || '').trim()) hc.setValue(FORMS_HEADERS[FORMS_HEADERS.length - 1]);
        } catch (e) { console.warn('[forms] local header failed: ' + e); }
    }
    return fsh;
}

/**
 * __45_ (Forms ledger): a post with report data that wrote a Visits row also gets a Forms row. Visit Link says what it
 * is: 'closing report' (departure / completion), 'record row' (a new row - no visit was running), else 'visit row'.
 * Never throws: a failed ledger write is audited and the post still succeeds (the Visits row already holds the report).
 */
function _formsLedger_(ss, sheet, p, statusAsSent, rowNum, isNewRow, notes, distance, sig, p1, p2, p3, p4) {
    try {
        const st = String(statusAsSent || '').trim().toUpperCase();
        const link = isNewRow ? 'record row' : (st.includes('DEPARTED') || st === 'COMPLETED') ? 'closing report' : 'visit row';
        _formsRecord_(ss, sheet, p, { status: st, rowNum: rowNum, link: link }, notes, distance, sig, p1, p2, p3, p4, true);
    } catch (e) {
        _audit_('handleWorkerPost:form-ledger-FAILED', p['Worker Name'], rowNum || '', '', '', p['Alarm Status'], p.idempotencyKey,
                'report not copied to Forms (the Visits row holds it): ' + String(e).substring(0, 200));
    }
}

/** Visit ID of a Visits row (col AB). backfill = give a pre-__44_ row an id now. Never throws; '' when unavailable. */
function _visitIdGet_(sheet, rowNum, backfill) {
    let id = '';
    try { if (sheet.getMaxColumns() >= VISIT_ID_COL) id = String(sheet.getRange(rowNum, VISIT_ID_COL).getValue() || '').trim(); } catch (_) { id = ''; }
    if (!id && backfill) { id = _visitIdNew_(rowNum); if (!_visitIdSet_(sheet, rowNum, id)) id = ''; }
    return id;
}
function _visitIdNew_(rowNum) { return 'V-' + Date.now().toString(36) + '-' + rowNum; }

/** Write a Visit ID to col AB (adds the column and its header if missing). Never throws; false if it could not. */
function _visitIdSet_(sheet, rowNum, id) {
    try {
        if (!id || !rowNum) return false;
        if (sheet.getMaxColumns() < VISIT_ID_COL) {
            sheet.insertColumnsAfter(sheet.getMaxColumns(), VISIT_ID_COL - sheet.getMaxColumns());
        }
        const hdr = sheet.getRange(1, VISIT_ID_COL);
        if (!String(hdr.getValue() || '').trim()) hdr.setValue(VISIT_ID_HEADER);
        sheet.getRange(rowNum, VISIT_ID_COL).setValue(_txt_(String(id)));   // __45_ (F83-5): text even if numeric
        return true;
    } catch (e) {
        _audit_('visitId:FAILED', '', rowNum, '', '', '', '', String(e).substring(0, 200));
        return false;
    }
}

// ==========================================
// __48_ (session 97): R04 WORKER REMINDERS, SETTINGS TAB, WORKER TOPIC, BUDGET GUARD
// ==========================================

/** __48_: forget a Settings read from an earlier execution (Apps Script starts each execution fresh; tests do not). */
function _settingsReset_() { _SETTINGS = null; }

/** __48_: "On" / "Off" (also yes / no, true / false, 1 / 0, a ticked checkbox). undefined when unreadable. */
function _settingOnOff_(v) {
    if (v === true || v === false) return v;
    const t = String(v == null ? '' : v).trim().toLowerCase();
    if (['on', 'yes', 'y', 'true', '1'].indexOf(t) > -1) return true;
    if (['off', 'no', 'n', 'false', '0'].indexOf(t) > -1) return false;
    return undefined;
}

/**
 * __48_ (R04, R33): the organisation's switches from the Settings tab (key / value / note), read once per execution.
 * A missing tab, key or blank value gives the default; an unreadable value gives the default and is listed in .bad
 * (shown in the Health email). Never throws and never writes: the sync (doGet) calls it without the script lock.
 */
function _settings_() {
    if (_SETTINGS) return _SETTINGS;
    const raw = {};
    let found = false, readErr = '';
    try {
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SETTINGS_SHEET_NAME);
        if (sh) {
            found = true;
            const last = sh.getLastRow();
            if (last >= 2) {
                sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) {
                    const k = String(r[0] == null ? '' : r[0]).trim().toUpperCase();
                    if (k && !(k in raw)) raw[k] = r[1];
                });
            }
        }
    } catch (e) { readErr = String(e).substring(0, 120); }
    const bad = [];
    const blank = function (v) { return v === '' || v === null || v === undefined; };
    const onOff = function (k, def) {
        if (!(k in raw) || blank(raw[k])) return def;
        const b = _settingOnOff_(raw[k]);
        if (b === undefined) { bad.push(k); return def; }
        return b;
    };
    const num = function (k, def, lo, hi) {
        if (!(k in raw) || blank(raw[k])) return def;
        const n = Number(String(raw[k]).trim());
        if (!isFinite(n) || Math.floor(n) !== n || n < lo || n > hi) { bad.push(k); return def; }
        return n;
    };
    const url = function (k) {
        if (!(k in raw) || blank(raw[k])) return '';
        const u = String(raw[k]).trim();
        if (!/^https:\/\/[^\s"'<>]+$/i.test(u) || u.length > 500) { bad.push(k); return ''; }
        return u;
    };
    // __71_ (P8): administrator contact for Help and support. Blank = not set. A value that cannot be trusted is shown as
    // blank and listed in .bad - never repaired by dropping characters. The escalation engine reads _settings_() too, so
    // nothing here may throw. The cell is never changed.
    const contact = function (k, read) {
        try {
            const v = raw[k];
            if (!(k in raw) || blank(v) || (typeof v === 'string' && !v.trim())) return '';
            const out = (typeof v === 'string' || typeof v === 'number') ? read(v) : '';   // a date or tick box is not a contact
            if (!out || /^#(ERROR!|NAME\?|REF!|VALUE!|N\/A|NUM!|NULL!|DIV\/0!)/.test(out)) { bad.push(k); return ''; }
            return out;
        } catch (e) { bad.push(k); return ''; }
    };
    const contactName = function (v) {
        if (typeof v !== 'string') return '';
        return Array.from(v.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim()).slice(0, 80).join('').trim();
    };
    const contactEmail = function (v) {
        const t = String(v).trim();
        return (t.length <= 80 && /^[\p{L}\p{N}._%+'\-]+@[\p{L}\p{M}\p{N}.\-]+\.\p{L}{2,}$/u.test(t)) ? t : '';
    };
    const contactPhone = function (v) {
        if (typeof v === 'number') {   // Sheets made it a number: a leading 0 or + is gone
            const cc = String(CONFIG.COUNTRY_CODE || '');
            if (!(cc === '+64' || cc.indexOf('%%') > -1) || !Number.isSafeInteger(v) || v <= 0) return '';   // NZ shapes only
            const d = String(v);
            if (d.indexOf('64') === 0 && d.length >= 9) return (d.length >= 10 && d.length <= 12) ? '+' + d : '';   // +64 typed
            return (d.length >= 8 && d.length <= 10) ? '0' + d : '';
        }
        let t = v.replace(/[‐-―−]/g, '-').replace(/[.\s]+/g, ' ').trim();
        if (t.charAt(0) === '+') t = t.replace(/\s?\(0\)\s?/, ' ');   // "+64 (0)21 ..." must not dial the 0
        if (t.length > 80 || !/^\+?[0-9 ()\-]+$/.test(t)) return '';   // words, a second number or an extension: not guessed
        const n = t.replace(/[^0-9]/g, '').length;
        return (n >= 7 && n <= 15) ? t : '';
    };
    _SETTINGS = {
        found: found, readErr: readErr,
        welfareChecks:         onOff('WELFARE_CHECKS', false),
        welfareDefaultMins:    num('WELFARE_DEFAULT_MINS', 60, 5, 240),
        welfareGraceMins:      num('WELFARE_GRACE_MINS', 2, 1, 10),
        workerWarnings:        onOff('WORKER_WARNINGS', true),
        workerWarningDailyCap: num('WORKER_WARNING_DAILY_CAP', 100, 0, 5000),
        workerAppUrl:          url('WORKER_APP_URL'),
        workerWarnQuietW1Mins: num('WORKER_WARN_QUIET_W1_MINS', 3, 0, 30),   // __49_ (R60)
        workerWarnQuietW2Mins: num('WORKER_WARN_QUIET_W2_MINS', 6, 0, 30),   // __49_ (R60)
        auditKeepDays:         num('AUDIT_KEEP_DAYS', 7, 1, 90),                // __50_ (R62)
        auditMaxRows:          num('AUDIT_MAX_ROWS', AUDIT_MAX_ROWS, 1000, 50000),   // __50_ (R62)
        adminAlertTopic:       (function () {   // __59_ (P2-5): '' = email only
            if (!('ADMIN_ALERT_TOPIC' in raw) || blank(raw.ADMIN_ALERT_TOPIC)) return '';
            const t = String(raw.ADMIN_ALERT_TOPIC).trim();
            if (!_topicOk_(t)) { bad.push('ADMIN_ALERT_TOPIC'); return ''; }
            return t;
        })(),
        adminName:             contact('ADMIN_CONTACT_NAME', contactName),      // __71_ (P8)
        adminEmail:            contact('ADMIN_CONTACT_EMAIL', contactEmail),
        adminPhone:            contact('ADMIN_CONTACT_PHONE', contactPhone),
        bad: bad
    };
    return _SETTINGS;
}

/** __48_ (R04, R33): the Settings the phone needs (sync meta.settings). The phone uses these before config.json. */
function _settingsForPhone_() {
    const st = _settings_();
    return { welfareChecks: st.welfareChecks, welfareDefaultMins: st.welfareDefaultMins, welfareGraceMins: st.welfareGraceMins,
             workerWarnings: st.workerWarnings, source: st.found ? 'sheet' : 'defaults',
             adminName: st.adminName, adminEmail: st.adminEmail, adminPhone: st.adminPhone };   // __71_ (P8)
}

/**
 * __48_: create the Settings tab with its defaults when missing, and add any key a later build introduces. Called by the
 * checker (script lock held), at most once an hour (CacheService). Values already in the tab are never changed.
 * Never throws.
 */
function _settingsEnsure_() {
    try {
        const cache = CacheService.getScriptCache();
        if (cache.get('SETTINGS_ENSURED') === '1') return;
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        let sh = ss.getSheetByName(SETTINGS_SHEET_NAME);
        if (!sh) {
            sh = ss.insertSheet(SETTINGS_SHEET_NAME);
            sh.appendRow(['Key', 'Value', 'Note']);
            try { sh.setFrozenRows(1); } catch (_) {}
        }
        const last = sh.getLastRow();
        const have = {};
        if (last >= 2) sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { have[String(r[0] == null ? '' : r[0]).trim().toUpperCase()] = 1; });
        const added = [];
        SETTINGS_DEFAULTS.forEach(function (d) { if (!have[d[0]]) { sh.appendRow(d.slice()); added.push(d[0]); } });
        if (added.length) {
            _audit_('settings:added', '', '', '', '', '', '', 'Settings tab: added ' + added.join(', ') + ' with default values');
            _settingsReset_();
        }
        cache.put('SETTINGS_ENSURED', '1', 3600);
    } catch (e) {
        _audit_('settings:ensure-FAILED', '', '', '', '', '', '', String(e).substring(0, 200) + ' - defaults in use');
    }
}

/** __48_: an ntfy topic name (letters, digits, _ and -, up to 64). */
function _topicOk_(t) { return /^[A-Za-z0-9_-]{1,64}$/.test(String(t == null ? '' : t)); }

/** __48_ (R04): a new unguessable worker topic, "otg-" + 24 random hex characters. */
function _workerTopicNew_() {
    let h = '';
    for (let i = 0; i < 4 && h.length < 24; i++) h += String(Utilities.getUuid()).replace(/[^0-9a-f]/gi, '').toLowerCase();
    if (h.length < 24) throw new Error('could not generate a topic');
    return 'otg-' + h.substring(0, 24);
}

/** __48_ (R04): the ntfy server the worker subscribes on (the Factory's ntfy Server, else ntfy.sh). */
function _ntfyPublicServer_() {
    const v = String(CONFIG.NTFY_SERVER || '');
    return (v && v.indexOf('%%') < 0 && /^https:\/\//i.test(v)) ? v.replace(/\/$/, '') : 'https://ntfy.sh';
}

/**
 * __48_ (R04): the Staff row for a worker, matched as getSyncData matches (lower case, trimmed).
 * { sheet, row, name, topic } or { error }. Inactive workers and a phone other than the one bound in col E are refused.
 */
function _staffFor_(workerName, deviceId) {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
    if (!sheet) return { error: 'Staff sheet missing.' };
    const want = String(workerName == null ? '' : workerName).toLowerCase().trim();
    if (!want) return { error: 'Worker name missing.' };
    const data = sheet.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
        if (String(data[i][0] == null ? '' : data[i][0]).toLowerCase().trim() !== want) continue;
        if (String(data[i][2] || '').trim().toLowerCase() === 'inactive') return { error: 'Access Denied.' };
        const bound = String(data[i][4] || '').trim();
        if (bound && bound !== String(deviceId == null ? '' : deviceId).trim()) return { error: 'This phone is not the one registered for this worker.' };
        const t = data[i][WORKER_TOPIC_COL - 1];
        return { sheet: sheet, row: i + 1, name: String(data[i][0]).trim(), topic: String(t == null ? '' : t).trim() };
    }
    return { error: 'Worker not found in Staff registry' };
}

/**
 * __48_ (R04, D-OPTIN): action 'workerTopic' - the worker's own reminder topic (Staff col J), made on the first request.
 * Called from the app's "Set up phone alerts" screen (worker __23_). doPost: the script lock is held.
 * The topic is never written to the Audit sheet (it must stay unguessable).
 */
function handleWorkerTopic(p) {
    const st = _staffFor_(p['Worker Name'], p.deviceId);
    if (st.error) {
        _audit_('workerTopic:refused', p['Worker Name'], '', '', '', '', '', st.error);
        return { status: 'error', message: st.error };
    }
    let topic = st.topic;
    if (topic && !_topicOk_(topic)) {
        _audit_('workerTopic:refused', st.name, '', '', '', '', '', 'Staff row ' + st.row + ' col J is not a valid ntfy topic name - not changed');
        return { status: 'error', message: 'Staff column J for this worker holds an invalid topic name. Ask your administrator to clear it.' };
    }
    if (!topic) {
        topic = _workerTopicNew_();
        const hdr = st.sheet.getRange(1, WORKER_TOPIC_COL);
        if (!String(hdr.getValue() || '').trim()) hdr.setValue(WORKER_TOPIC_HEADER);
        st.sheet.getRange(st.row, WORKER_TOPIC_COL).setValue(topic);
        _audit_('workerTopic:created', st.name, '', '', '', '', '', 'Staff row ' + st.row + ' col J set (topic not logged)');
    }
    return { status: 'success', workerTopic: topic, ntfyServer: _ntfyPublicServer_(), workerWarnings: _settings_().workerWarnings };
}

/**
 * __48_ (R04): action 'workerTopicTest' - one urgent test reminder to the worker's own topic, at most one a minute.
 * HARD RULE: never during an alarm. The reply then reads exactly like the once-a-minute refusal, so the phone screen
 * never shows that an alarm (a DURESS clear looks normal on the phone) is active. Counts against the daily cap.
 */
function handleWorkerTopicTest(p) {
    const st = _staffFor_(p['Worker Name'], p.deviceId);
    if (st.error) return { status: 'error', message: st.error };
    if (!st.topic || !_topicOk_(st.topic)) return { status: 'error', message: 'Set up phone alerts first.' };
    const cache = CacheService.getScriptCache();
    const ck = 'WTTEST_' + st.name.toLowerCase().substring(0, 200);
    let recent = false;
    try { recent = cache.get(ck) === '1'; } catch (_) {}
    if (recent) return { status: 'error', message: WARN_TEST_BUSY_MSG };
    const why = _workerAlarmActive_(st.name);
    if (why) {
        _audit_('workerTopicTest:skip', st.name, '', '', '', '', '', 'test not sent: ' + why + ' - hard rule: no push to the worker during an alarm');
        return { status: 'error', message: WARN_TEST_BUSY_MSG };
    }
    const set = _settings_();
    if (!_warnBudgetTake_(set.workerWarningDailyCap)) {
        return { status: 'error', message: 'Daily reminder limit reached - test not sent. Contact alarms are not affected.' };
    }
    try { cache.put(ck, '1', 60); } catch (_) {}
    const topic = st.topic, click = set.workerAppUrl;
    _sendOrQueue_('workerTopicTest', function () {
        const r = _sendNtfy(topic, 'Test - safety reminders work',
            'This is a test from ' + CONFIG.ORG_NAME + '. If it arrived with your phone locked, safety reminders will reach you.',
            'urgent', 'white_check_mark', click ? { click: click } : null);
        if (!r || !r.ok) throw new Error('ntfy did not accept the test' + (r && r.code ? ' (HTTP ' + r.code + ')' : ''));
    });
    _audit_('workerTopicTest:queued', st.name, '', '', '', '', '', 'test reminder queued (sent after the lock is released)');
    return { status: 'success', message: 'Test sent. It should arrive within a minute.' };
}

/**
 * __48_ (R04 hard rule): why this Visits row (array, col A = index 0) has an alarm active, or ''. Active = open and
 * col K rank 2+ (OVERDUE ALARM, an OVERDUE tier, EMERGENCY, PANIC, SOS, DURESS) or contacts alerted for its due time.
 */
function _rowAlarmReason_(row) {
    if (!row) return '';
    const st = String(row[10] || '').toUpperCase();
    if (st.includes('DEPARTED') || st.includes('COMPLETED') || st.includes('DATA_ENTRY_ONLY') || st.includes('USER_SAFE')) return '';
    if (_alarmRank_(st) >= 2) return 'alarm active (col K ' + st.substring(0, 40) + ')';
    if (_alertAudience_(row) !== 'none') return 'contacts already alerted for this due time';
    return '';
}

/** __48_ (R04 hard rule): the reason the worker's latest Visits row has an alarm active, or ''. Reads only; unsure = a reason. */
function _workerAlarmActive_(name) {
    try {
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        if (!sh) return '';
        const last = sh.getLastRow();
        if (last < 2) return '';
        const start = Math.max(2, last - 300);
        const data = sh.getRange(start, 1, last - start + 1, _readWidth_(sh)).getValues();
        const want = String(name == null ? '' : name).toLowerCase().trim();
        let best = null, bestT = -Infinity;
        for (let i = 0; i < data.length; i++) {
            if (String(data[i][2] == null ? '' : data[i][2]).toLowerCase().trim() !== want) continue;
            let t = new Date(data[i][0]).getTime();
            if (isNaN(t)) t = -Infinity;
            if (!best || t >= bestT) { best = data[i]; bestT = t; }
        }
        return _rowAlarmReason_(best);
    } catch (e) {
        return 'Visits could not be read (' + String(e).substring(0, 60) + ')';
    }
}

/** __48_ (D-BUDGET): a day key in local time, "yyyy-MM-dd". */
function _warnDay_(d) {
    const t = String(_fmtLocal_(d, 'yyyy-MM-dd') || '').substring(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : d.toISOString().substring(0, 10);
}
function _warnCountParse_(raw) {
    const p = String(raw == null ? '' : raw).split('|');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p[0] || '')) return null;
    return { day: p[0], n: parseInt(p[1], 10) || 0, hit: p[2] === '1' };
}

/**
 * __48_ (D-BUDGET): take one worker reminder (or test) from today's allowance. false = the cap is reached. Contact alarms
 * never come here. Every caller holds the script lock (checker, doPost). Never throws: if the counter itself fails the
 * reminder still goes (a broken counter must not silence every reminder).
 */
function _warnBudgetTake_(cap) {
    try {
        const today = _warnDay_(new Date());
        const raw = sp.getProperty('WORKER_WARN_DAY');
        let cur = _warnCountParse_(raw);
        if (!cur || cur.day !== today) {
            if (cur) sp.setProperty('WORKER_WARN_PREV', raw);
            cur = { day: today, n: 0, hit: false };
        }
        const save = function () { sp.setProperty('WORKER_WARN_DAY', cur.day + '|' + cur.n + '|' + (cur.hit ? '1' : '0')); };
        if (cur.n >= cap) {
            if (!cur.hit) {
                cur.hit = true;
                _audit_('warn:cap-reached', '', '', '', '', '', '', cur.n + ' worker reminders sent today (cap ' + cap +
                        ') - no more today. Contact alarms are not affected. The cap is WORKER_WARNING_DAILY_CAP in the Settings tab.');
            }
            save();
            return false;
        }
        cur.n++;
        save();
        return true;
    } catch (e) {
        try { console.warn('[warn] budget counter failed: ' + e); } catch (_) {}
        return true;
    }
}

/** __48_ (D-BUDGET): the Health email cell - on/off, reminders sent per day, the cap, unreadable Settings values. */
function _warnHealthHtml_() {
    try {
        const set = _settings_();
        const fmt = function (raw) { const c = _warnCountParse_(raw); return c ? (c.day + ': ' + c.n + (c.hit ? ' - CAP REACHED' : '')) : ''; };
        const days = [fmt(sp.getProperty('WORKER_WARN_PREV')), fmt(sp.getProperty('WORKER_WARN_DAY'))].filter(Boolean);
        let html = '<strong>' + (set.workerWarnings ? 'On' : 'Off') + '</strong> - sent ' + _escHtml(days.join('; ') || 'none yet') +
                   ' (cap ' + set.workerWarningDailyCap + ' a day; contact alarms are never capped)' +
                   '<br><span style="font-size:11px;color:#888">Sent only when the phone has gone quiet: Critical Timing "ends in 5 min" after ' +
                   _quietText_(set.workerWarnQuietW1Mins) + '; standard "check in now" after ' + _quietText_(set.workerWarnQuietW2Mins) + '.</span>';
        if (!set.found) html += '<br><span style="font-size:11px;color:#e67e22">Settings tab not found - defaults in use (the escalation engine creates it).</span>';
        if (set.bad.length) html += '<br><span style="font-size:11px;color:#c0392b">Settings tab: unreadable value for ' + _escHtml(set.bad.join(', ')) + ' - default used.</span>';
        return html;
    } catch (e) { return 'unavailable'; }
}

/** __48_ (R04): what Visits col Z holds for THIS due time. Format "<due ISO>|W1,W2x|<claim ISO>". */
function _warnMemInfo_(raw, dueIso) {
    const t = String(raw == null ? '' : raw).trim();
    if (!t) return { has: false, same: false, tokens: [] };
    const parts = t.split('|');
    const same = parts[0] === dueIso;
    return { has: true, same: same, tokens: same ? String(parts[1] || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean) : [] };
}

/** __48_ (R04): record a reminder decision in col Z (claim before send). '' when it could not be written. Never throws. */
function _warnMemClaim_(sheet, rowNum, dueIso, z, tok, worker) {
    try {
        if (sheet.getMaxColumns() < WARN_COL) sheet.insertColumnsAfter(sheet.getMaxColumns(), WARN_COL - sheet.getMaxColumns());
        const hdr = sheet.getRange(1, WARN_COL);
        if (!String(hdr.getValue() || '').trim()) hdr.setValue(WARN_HEADER);
        const val = dueIso + '|' + (z.same ? z.tokens : []).concat([tok]).join(',') + '|' + new Date().toISOString();
        sheet.getRange(rowNum, WARN_COL).setValue(val);
        _audit_('warn:claim', worker, rowNum, '', '', '', '', 'col Z = ' + val);
        return val;
    } catch (e) {
        _audit_('warn:claim-FAILED', worker, rowNum, '', '', '', '', String(e).substring(0, 200) + ' - reminder not sent');
        return '';
    }
}

/** __48_ (R04): Settings and Staff topics for one checker run, loaded the first time a reminder is due. */
function _warnCtx_(ctx) {
    if (ctx.loaded) return ctx;
    ctx.loaded = true;
    ctx.settings = _settings_();
    ctx.topics = {};
    if (!ctx.settings.workerWarnings) return ctx;
    try {
        const st = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (st) st.getDataRange().getValues().forEach(function (r, i) {
            if (i === 0) return;
            const n = String(r[0] == null ? '' : r[0]).toLowerCase().trim();
            const t = String(r[WORKER_TOPIC_COL - 1] == null ? '' : r[WORKER_TOPIC_COL - 1]).trim();
            if (n && t && _topicOk_(t) && String(r[2] || '').trim().toLowerCase() !== 'inactive') ctx.topics[n] = t;
        });
    } catch (e) { _audit_('warn:staff-read-FAILED', '', '', '', '', '', '', String(e).substring(0, 200)); }
    return ctx;
}

/**
 * __48_ (R04), changed in __49_ (R60): decide a reminder to the worker's own phone for this row. Checker, lock held.
 *   W1 at due - 5 min: Critical Timing visits and trips ONLY (priority high) - __49_.
 *   W2 at due + (grace - 3) min: not Critical Timing, none when the grace is 3 min or less (urgent).
 * __49_ (R60): sent only when the phone has gone quiet - nothing heard (Visits col AF) for more than
 * WORKER_WARN_QUIET_W1_MINS / _W2_MINS (0 = always). Heard recently = not sent and NOT claimed: the next run inside the
 * window looks again. A W1h / W2h marker in col Z keeps the "heard" Audit row to one per due time.
 * A reminder whose moment passed more than 3 min ago is not sent; W2's window also ends when contacts are alerted.
 * Decided once per due time: col Z gets W1 / W2 (claimed before the send) or W1x / W2x (skipped, with an Audit row).
 * HARD RULE: never a push while an alarm is active on the row (_rowAlarmReason_). Checked first, and again just before
 * sending. Nothing is written for a worker with no topic (Staff col J) or when WORKER_WARNINGS is Off.
 */
function _warnCheck_(sheet, rowNum, entry, worker, due, diffMins, isCritical, status, warns, ctx) {
    const g = _graceMinutes_();
    const w = (isCritical && diffMins >= -5 && diffMins <= -2) ? 1
            : (!isCritical && g > 3 && diffMins >= g - 3 && diffMins < g) ? 2 : 0;
    if (!w) return;
    const dueIso = due.toISOString();
    const z = _warnMemInfo_(entry[WARN_COL - 1], dueIso);
    if (z.tokens.indexOf('W' + w) > -1 || z.tokens.indexOf('W' + w + 'x') > -1) return;   // decided already
    _warnCtx_(ctx);
    if (!ctx.settings.workerWarnings) return;
    const topic = ctx.topics[String(worker == null ? '' : worker).toLowerCase().trim()];
    if (!topic) return;
    let skip = _rowAlarmReason_(entry), heardNote = '';
    if (skip) skip += ' - hard rule: no push to the worker during an alarm';
    else {
        // __49_ (R60): only when the phone has gone quiet. Before the budget: a held-back reminder costs nothing.
        const quiet = w === 1 ? ctx.settings.workerWarnQuietW1Mins : ctx.settings.workerWarnQuietW2Mins;
        const heard = _warnHeard_(entry[LAST_HEARD_COL - 1], quiet);
        if (heard.alive) {
            if (z.tokens.indexOf('W' + w + 'h') < 0 && _warnMemClaim_(sheet, rowNum, dueIso, z, 'W' + w + 'h', worker)) {
                _audit_('warn:skip', worker, rowNum, status, '', '', '', 'W' + w + ' held back: phone heard ' + heard.mins.toFixed(1) +
                        ' min ago (sent only after more than ' + quiet + ' min of silence) - looked at again each minute while the window is open' +
                        ' (diff=' + diffMins.toFixed(1) + 'm)');
            }
            return;   // not decided: no claim, so the next run looks again
        }
        heardNote = heard.note;
        if (!_warnBudgetTake_(ctx.settings.workerWarningDailyCap)) skip = 'daily cap reached (' + ctx.settings.workerWarningDailyCap + ')';
    }
    const claim = _warnMemClaim_(sheet, rowNum, dueIso, z, 'W' + w + (skip ? 'x' : ''), worker);
    if (skip) {
        _audit_('warn:skip', worker, rowNum, status, '', '', '', 'W' + w + ' not sent: ' + skip + ' (diff=' + diffMins.toFixed(1) + 'm)');
        return;
    }
    if (!claim) return;   // not recorded = not sent (an unrecorded reminder would repeat every minute)
    warns.push({ worker: worker, rowNum: rowNum, w: w, topic: topic, dueIso: dueIso, claimVal: claim,
                 alertIso: new Date(due.getTime() + g * 60000).toISOString(),
                 loc: String(entry[12] == null ? '' : entry[12]), isTrip: String(status).toUpperCase().indexOf('TRAVEL') > -1,
                 click: ctx.settings.workerAppUrl, heardNote: heardNote });
}

/**
 * __48_ (R04 hard rule, at send time): why this reminder must not go now, or ''. Re-reads the row without the lock:
 * an alarm, a departure or an extension that landed since the decision stops the push. Unreadable = do not push.
 */
function _warnStillOk_(sh, w) {
    if (!sh) return 'Visits sheet not readable';
    let row;
    try { row = sh.getRange(w.rowNum, 1, 1, _readWidth_(sh)).getValues()[0]; }
    catch (e) { return 'row could not be re-read'; }
    if (String(row[2]) !== String(w.worker)) return 'row changed';
    const st = String(row[10] || '').toUpperCase();
    if (st.includes('DEPARTED') || st.includes('COMPLETED') || st.includes('DATA_ENTRY_ONLY') || st.includes('USER_SAFE')) return 'visit closed';
    if (w.w === 3) {   // __50_ (R03): the welfare push - stop it if the check was answered (col AD moved) or cleared
        const wd = _welfareDueInfo_(row[WELFARE_DUE_COL - 1]);
        if (!wd || wd.wIso !== w.welfareIso) return 'welfare check answered or moved';
    } else if (!_sameDue_(row[20], w.dueIso)) return 'due time changed';
    const a = _rowAlarmReason_(row);
    return a ? a + ' - hard rule: no push to the worker during an alarm' : '';
}

/** __48_ (R04): reminder wording. Site or destination name and the due time only - no GPS, no contact names. */
function _warnMessage_(w) {
    if (w.w === 3 && w.early) {   // __54_ (R73): early welfare push. Site name and the check time only.
        const placeE = String(w.loc || '').replace(/\s+/g, ' ').trim().substring(0, 80);
        const minsE = Math.max(1, Math.ceil((new Date(w.welfareIso).getTime() - Date.now()) / 60000));
        return { title: 'Welfare check in ' + minsE + ' min - open the app and tap Check in now',
                 body: (placeE ? placeE + ' - ' : '') + 'welfare check at ' + (_clockText_(new Date(w.welfareIso)) || 'the check time') +
                       '. Checking in now answers it early.', tags: 'bell' };
    }
    if (w.w === 3) {   // __50_ (R03): welfare check push. Site name and times only.
        const place3 = String(w.loc || '').replace(/\s+/g, ' ').trim().substring(0, 80);
        return { title: 'Welfare check - open the app and tap I\'m OK',
                 body: (place3 ? place3 + ' - ' : '') + 'your contact will be alerted at ' + (_clockText_(new Date(w.alertIso)) || 'the end of the check') +
                       ' if there is no answer.', tags: 'bell' };
    }
    const due = new Date(w.dueIso);
    const t = _clockText_(due) || 'the due time';
    const place = String(w.loc || '').replace(/\s+/g, ' ').trim().substring(0, 80);
    const where = place ? (w.isTrip ? 'Heading to ' + place : place) + ' - ' : '';
    const act = w.isTrip ? 'Open the app to extend or end the trip.' : 'Open the app to extend or depart.';
    const minsTo = function (iso) { return Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000)); };
    if (w.w === 1) {
        return { title: (w.isTrip ? 'Trip' : 'Visit') + ' ends in ' + minsTo(w.dueIso) + ' min', body: where + 'due ' + t + '.\n' + act,
                 tags: 'hourglass_flowing_sand' };
    }
    return { title: 'Check in now - your contact will be alerted in ' + minsTo(w.alertIso) + ' min', body: where + 'was due ' + t + '.\n' + act,
             tags: 'warning' };
}

/**
 * __48_ (R04): send the reminders decided by the checker - lock released, after the contact alerts. Each is checked
 * against the hard rule again first. A failed send is audited and NOT retried (a reminder only: contacts are still
 * alerted on time, and a retry would spend the message allowance).
 */
function _runWarnSends_(warns) {
    if (!warns || !warns.length) return;
    let sh = null;
    try { sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits'); } catch (_) {}
    warns.forEach(function (w) {
        const t0 = Date.now();
        const lab = 'W' + w.w + (w.early ? 'e' : '');   // __54_: W3e = the early welfare push
        try {
            const why = _warnStillOk_(sh, w);
            if (why) { _audit_('warn:skip-at-send', w.worker, w.rowNum, '', '', '', '', lab + ' not sent: ' + why); return; }
            const m = _warnMessage_(w);
            const r = _sendNtfy(w.topic, m.title, m.body, (w.w === 1 || w.early) ? 'high' : 'urgent', m.tags, w.click ? { click: w.click } : null);
            if (r && r.ok) {
                _audit_('warn:sent', w.worker, w.rowNum, '', '', '', '', lab + ' sent in ' + (Date.now() - t0) + 'ms (' + r.via + ')' +
                        (w.heardNote ? ' - ' + w.heardNote : ''));
            } else {
                _audit_('warn:send-FAILED', w.worker, w.rowNum, '', '', '', '', lab + ' not accepted' + (r && r.code ? ' (HTTP ' + r.code + ')' : '') +
                        ' - not retried (a reminder only; contacts are still alerted on time)');
            }
        } catch (e) {
            _audit_('warn:send-FAILED', w.worker, w.rowNum, '', '', '', '', lab + ' threw: ' + String(e).substring(0, 200) + ' - not retried');
        }
    });
}

// ==========================================
// __49_ (session 99): R60 - WORKER REMINDERS ONLY WHEN THE PHONE HAS GONE QUIET
// ==========================================

/**
 * __49_ (R60): Visits col AF "Last Heard (UTC)" - the server time (ISO) of the latest accepted phone post that wrote this
 * row, whatever its status and whether or not it had a GPS fix. Called inside the doPost lock, next to the col A write.
 * Never throws: a failed stamp must not fail the post. A missing stamp makes the phone look silent, so the reminder is
 * sent - the safe side.
 */
function _lastHeardSet_(sheet, rowNum, d) {
    try {
        if (!sheet || !rowNum) return;
        if (sheet.getMaxColumns() < LAST_HEARD_COL) sheet.insertColumnsAfter(sheet.getMaxColumns(), LAST_HEARD_COL - sheet.getMaxColumns());
        if (!_LOCAL_HDR_DONE.lastHeard) {
            _LOCAL_HDR_DONE.lastHeard = true;
            const hc = sheet.getRange(1, LAST_HEARD_COL);
            if (!String(hc.getValue() || '').trim()) hc.setValue(LAST_HEARD_HEADER);
        }
        sheet.getRange(rowNum, LAST_HEARD_COL).setValue(d.toISOString());
    } catch (e) {
        _audit_('lastHeard:FAILED', '', rowNum, '', '', '', '', String(e).substring(0, 200) + ' - reminders treat this phone as silent');
    }
}

/** __49_ (R60): a Last Heard cell (a Date, or ISO text) as milliseconds, or null when empty or unreadable. */
function _lastHeardMs_(v) {
    if (Object.prototype.toString.call(v) === '[object Date]') { const t = v.getTime(); return isNaN(t) ? null : t; }
    const s = String(v == null ? '' : v).trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
    const t = new Date(s).getTime();
    return isNaN(t) ? null : t;
}

/**
 * __49_ (R60): has the phone been heard within `quiet` minutes? { alive, mins, note }. quiet 0 = never alive (always send).
 * Empty, unreadable or future (more than 1 min ahead) stamps = silent: when in doubt the reminder goes.
 */
function _warnHeard_(raw, quiet) {
    if (!(quiet > 0)) return { alive: false, mins: null, note: 'quiet threshold 0 - always sent' };
    const t = _lastHeardMs_(raw), now = Date.now();
    if (t === null || t > now + 60000) return { alive: false, mins: null, note: 'no readable Last Heard stamp (col AF) - treated as silent' };
    const mins = Math.max(0, (now - t) / 60000);
    if (mins > quiet) return { alive: false, mins: mins, note: 'phone silent ' + mins.toFixed(1) + ' min' };
    return { alive: true, mins: mins, note: '' };
}

/** __49_ (R60): a quiet threshold for the Health email. */
function _quietText_(n) { return n > 0 ? 'more than ' + n + ' min of silence' : 'always (threshold 0)'; }

// ==========================================
// __50_ (session 101): R03 - SERVER-SIDE WELFARE CHECKS
// ==========================================
// Design: claude/R03_R04_DESIGN_S95.md section 4 and the R03 register row (D-ESC option (c), D-MARGIN, D-TRIP).
//   Col AD "Welfare Due"    = "<next welfare time ISO>|<interval minutes>"  (blank = no server welfare checks on this row)
//   Col AE "Welfare Memory" = "<welfare time ISO>|<tokens>|<effective due ISO>|<written ISO>"
//                             tokens: P = welfare push claimed, Px = push decided not to send, M = missed - escalating.
//                             __54_: E = early push claimed, Ex = early push decided not to send, Eh = held back (phone heard).
// A miss makes the visit overdue from that moment: the existing ladders run from an EFFECTIVE DUE time (standard: the miss
// minus the grace period, so tier 1 goes at the miss; Critical Timing: the miss itself). It is stored in col AE so a Settings
// change can never move it (a moved key would restart the ladder). The escalation stays on until a WELFARE_OK, a PIN clear
// or the end of the visit, whatever WELFARE_CHECKS says later (an escalation that has started is never silently stopped).

/** __50_: col AD as { wMs, wIso, mins } (mins null when not readable), or null when blank or unreadable. */
function _welfareDueInfo_(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    const p = s.split('|');
    const t = _lastHeardMs_(p[0]);
    if (t === null) return null;
    const m = parseInt(p[1], 10);
    return { wMs: t, wIso: new Date(t).toISOString(), mins: (m >= 1 && m <= 480) ? m : null };
}

/** __50_: col AE as { has, wIso, tokens, effMs, effIso }. */
function _welfareMemInfo_(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return { has: false, wIso: '', tokens: [], effMs: null, effIso: '' };
    const p = s.split('|');
    const w = _lastHeardMs_(p[0]);
    const e = p[2] ? _lastHeardMs_(p[2]) : null;
    return { has: true, wIso: w === null ? '' : new Date(w).toISOString(),
             tokens: String(p[1] || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
             effMs: e, effIso: e === null ? '' : new Date(e).toISOString() };
}

/**
 * __50_: the welfare escalation running on this Visits row (array, col A = index 0), or null.
 * Running = col AE holds M with a readable effective due, for the welfare time col AD still names (a WELFARE_OK or a PIN clear
 * moves col AD, which ends it). An old phone never fills col AD: then col AE alone decides (cleared by the clear itself).
 */
function _welfareActive_(row) {
    if (!row) return null;
    const m = _welfareMemInfo_(row[WELFARE_MEM_COL - 1]);
    if (!m.has || m.tokens.indexOf('M') < 0 || m.effMs === null) return null;
    const d = _welfareDueInfo_(row[WELFARE_DUE_COL - 1]);
    if (d && d.wIso !== m.wIso) return null;
    return { wIso: m.wIso, effIso: m.effIso, eff: new Date(m.effMs) };
}

/** __50_: make sure cols AD / AE exist and have their headers (once per execution). Throws if the sheet refuses. */
function _welfareColsReady_(sheet) {
    if (sheet.getMaxColumns() < WELFARE_MEM_COL) sheet.insertColumnsAfter(sheet.getMaxColumns(), WELFARE_MEM_COL - sheet.getMaxColumns());
    if (_LOCAL_HDR_DONE.welfare) return;
    _LOCAL_HDR_DONE.welfare = true;
    const h1 = sheet.getRange(1, WELFARE_DUE_COL), h2 = sheet.getRange(1, WELFARE_MEM_COL);
    if (!String(h1.getValue() || '').trim()) h1.setValue(WELFARE_DUE_HEADER);
    if (!String(h2.getValue() || '').trim()) h2.setValue(WELFARE_MEM_HEADER);
}

/** __50_: write col AD (date null = blank). Never throws; false when it could not. */
function _welfareDueSet_(sheet, rowNum, d, mins, worker) {
    try {
        _welfareColsReady_(sheet);
        sheet.getRange(rowNum, WELFARE_DUE_COL).setValue(d ? d.toISOString() + '|' + mins : '');
        return true;
    } catch (e) {
        _audit_('welfare:due-FAILED', worker, rowNum, '', '', '', '', String(e).substring(0, 200));
        return false;
    }
}

/** __50_: write col AE (tokens null = blank). Returns the value written ('' for blank or on failure). Never throws. */
function _welfareMemWrite_(sheet, rowNum, wIso, tokens, effIso, worker) {
    try {
        _welfareColsReady_(sheet);
        const val = tokens ? wIso + '|' + tokens.join(',') + '|' + (effIso || '') + '|' + new Date().toISOString() : '';
        sheet.getRange(rowNum, WELFARE_MEM_COL).setValue(val);
        return val;
    } catch (e) {
        _audit_('welfare:memory-FAILED', worker, rowNum, '', '', '', '', String(e).substring(0, 200));
        return '';
    }
}

/** __50_: a welfare interval from a post, clamped to 5-480 minutes (the phone's own range). null when absent or unreadable. */
function _welfareMins_(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return null;
    const n = parseInt(s, 10);
    if (!(n >= 1)) return null;
    return Math.min(480, Math.max(5, n));
}

/**
 * __50_ (R03): arm the server welfare check on a new visit row. Only for ARRIVED (never a trip - D-TRIP), only when the post
 * carries "Welfare Interval" (the phone is running welfare checks: worker __24_) and WELFARE_CHECKS is On. Never throws.
 */
function _welfareArm_(sheet, rowNum, p, ts) {
    const worker = p && p['Worker Name'];
    try {
        if (String(p['Alarm Status'] || '').trim().toUpperCase() !== 'ARRIVED') return;
        const raw = p['Welfare Interval'];
        if (raw === undefined || raw === null || String(raw).trim() === '') return;
        if (String(p['Notes'] || '').indexOf('Travel to') > -1) return;
        const set = _settings_();
        if (!set.welfareChecks) {
            _audit_('welfare:not-armed', worker, rowNum, '', '', 'ARRIVED', p.idempotencyKey,
                    'the phone sent a welfare interval but WELFARE_CHECKS is Off in the Settings tab - no server welfare checks on this visit');
            return;
        }
        let mins = _welfareMins_(raw), note = '';
        if (mins === null) { mins = set.welfareDefaultMins; note = ' (interval "' + String(raw).substring(0, 20) + '" unreadable - Settings default used)'; }
        else if (String(mins) !== String(raw).trim()) note = ' (sent "' + String(raw).substring(0, 20) + '" - kept within 5 to 480)';
        const w = new Date(ts.getTime() + mins * 60000);
        if (_welfareDueSet_(sheet, rowNum, w, mins, worker)) {
            _audit_('welfare:armed', worker, rowNum, '', '', 'ARRIVED', p.idempotencyKey,
                    'first welfare check at ' + w.toISOString() + ' (every ' + mins + ' min, ' + set.welfareGraceMins + ' min to answer)' + note);
        }
    } catch (e) { _audit_('welfare:arm-FAILED', worker, rowNum, '', '', '', '', String(e).substring(0, 200)); }
}

/**
 * __50_ (R03): checker, lock held. Returns the running escalation { wIso, effIso, eff } when its effective due time is earlier
 * than the visit's own due time (the caller then escalates from it), else null. On the way it:
 *   - records a miss (col AE M) once the welfare time + WELFARE_GRACE_MINS has passed (D-MARGIN: no extra margin);
 *   - inside the grace period, queues one push to the worker's own phone (needs phone alerts; hard rule; daily cap).
 * Nothing new happens when WELFARE_CHECKS is Off, on a trip (D-TRIP), when the welfare time is at or after the visit's due
 * time (the normal ladder covers it), or while col K holds EMERGENCY / PANIC / SOS / DURESS (already alerted).
 */
function _welfareCheck_(sheet, rowNum, entry, worker, dueU, status, isCritical, warns, ctx) {
    const act = _welfareActive_(entry);
    if (act) return act.eff.getTime() < dueU.getTime() ? act : null;
    const d = _welfareDueInfo_(entry[WELFARE_DUE_COL - 1]);
    if (!d) return null;
    const set = _settings_();
    if (!set.welfareChecks) return null;
    if (d.wMs >= dueU.getTime()) return null;
    if (String(status).toUpperCase().indexOf('TRAVEL') > -1 || String(entry[11] || '').indexOf('Travel to') > -1) return null;
    if (_alarmRank_(String(status)) >= 3) return null;
    const now = Date.now();
    if (now < d.wMs) {
        if (warns) {   // __54_ (R73): the early push before the check time (locked phone). Never touches the escalation.
            try { _welfareEarlyPush_(sheet, rowNum, entry, worker, d, d.mins || set.welfareDefaultMins, status, warns, ctx); }
            catch (e) { _audit_('welfare:early-error', worker, rowNum, status, '', '', '', String(e).substring(0, 200) + ' - the escalation is unaffected'); }
        }
        return null;
    }
    const missMs = d.wMs + set.welfareGraceMins * 60000;
    if (now < missMs) {
        if (warns) {
            try { _welfarePush_(sheet, rowNum, entry, worker, d, missMs, status, warns, ctx); }
            catch (e) { _audit_('welfare:push-error', worker, rowNum, status, '', '', '', String(e).substring(0, 200) + ' - the escalation is unaffected'); }
        }
        return null;
    }
    const effMs = Math.min(dueU.getTime(), isCritical ? missMs : missMs - _graceMinutes_() * 60000);
    if (effMs >= dueU.getTime()) return null;
    const effIso = new Date(effMs).toISOString();
    const m = _welfareMemInfo_(entry[WELFARE_MEM_COL - 1]);
    const toks = (m.has && m.wIso === d.wIso) ? m.tokens.filter(function (t) { return t !== 'M'; }) : [];
    _welfareMemWrite_(sheet, rowNum, d.wIso, toks.concat(['M']), effIso, worker);   // a failed write: the next run decides the same again
    _audit_('welfare:missed', worker, rowNum, status, '', '', '', 'welfare check at ' + d.wIso + ' not answered within ' + set.welfareGraceMins +
            ' min - the visit is overdue from now (' + (isCritical ? 'Critical Timing ladder, both contacts' : 'standard ladder, tier 1 to the main contact') +
            '); effective due ' + effIso + ' (server)');
    return { wIso: d.wIso, effIso: effIso, eff: new Date(effMs) };
}

/** __50_ (R03): the welfare push to the worker's own phone (once per welfare time). Same rules as the R04 reminders. */
function _welfarePush_(sheet, rowNum, entry, worker, d, missMs, status, warns, ctx) {
    const m = _welfareMemInfo_(entry[WELFARE_MEM_COL - 1]);
    const toks = (m.has && m.wIso === d.wIso) ? m.tokens : [];
    if (toks.indexOf('P') > -1 || toks.indexOf('Px') > -1) return;
    _warnCtx_(ctx);
    if (!ctx.settings.workerWarnings) return;
    const topic = ctx.topics[String(worker == null ? '' : worker).toLowerCase().trim()];
    if (!topic) return;
    let skip = _rowAlarmReason_(entry);
    if (skip) skip += ' - hard rule: no push to the worker during an alarm';
    else if (!_warnBudgetTake_(ctx.settings.workerWarningDailyCap)) skip = 'daily cap reached (' + ctx.settings.workerWarningDailyCap + ')';
    const val = _welfareMemWrite_(sheet, rowNum, d.wIso, toks.concat([skip ? 'Px' : 'P']), '', worker);
    if (skip) { _audit_('warn:skip', worker, rowNum, status, '', '', '', 'W3 (welfare check) not sent: ' + skip); return; }
    if (!val) return;   // not recorded = not sent (an unrecorded push would repeat every minute)
    warns.push({ worker: worker, rowNum: rowNum, w: 3, topic: topic, dueIso: d.wIso, welfareIso: d.wIso,
                 alertIso: new Date(missMs).toISOString(), loc: String(entry[12] == null ? '' : entry[12]), isTrip: false,
                 click: ctx.settings.workerAppUrl, heardNote: 'welfare check at ' + d.wIso });
}

/**
 * __54_ (R73): the EARLY welfare push (W3e) to the worker's own phone - checker, lock held. Window: from the check time
 * minus the lead (interval / 3, at most WELFARE_EARLY_MAX_MINS) to WELFARE_EARLY_END_MS before it. Sent only when the
 * phone has gone quiet (col AF older than WORKER_WARN_QUIET_W1_MINS; 0 = always). Heard = held back, NOT claimed (the
 * next run looks again; one Eh marker keeps the Audit row to one per check time). Otherwise decided once in col AE:
 * E (claimed before the send) or Ex (hard rule / daily cap). Nothing is written for a worker with no topic or when
 * WORKER_WARNINGS is Off.
 */
function _welfareEarlyPush_(sheet, rowNum, entry, worker, d, mins, status, warns, ctx) {
    const leadMs = Math.min(WELFARE_EARLY_MAX_MINS, Number(mins) / 3) * 60000;
    if (!(leadMs > 0)) return;
    const now = Date.now();
    if (now < d.wMs - leadMs || now >= d.wMs - WELFARE_EARLY_END_MS) return;
    const m = _welfareMemInfo_(entry[WELFARE_MEM_COL - 1]);
    const toks = (m.has && m.wIso === d.wIso) ? m.tokens : [];
    if (toks.indexOf('E') > -1 || toks.indexOf('Ex') > -1) return;   // decided already
    _warnCtx_(ctx);
    if (!ctx.settings.workerWarnings) return;
    const topic = ctx.topics[String(worker == null ? '' : worker).toLowerCase().trim()];
    if (!topic) return;
    let skip = _rowAlarmReason_(entry), heardNote = '';
    if (skip) skip += ' - hard rule: no push to the worker during an alarm';
    else {
        const quiet = ctx.settings.workerWarnQuietW1Mins;
        const heard = _warnHeard_(entry[LAST_HEARD_COL - 1], quiet);
        if (heard.alive) {
            if (toks.indexOf('Eh') < 0 && _welfareMemWrite_(sheet, rowNum, d.wIso, toks.concat(['Eh']), '', worker)) {
                _audit_('warn:skip', worker, rowNum, status, '', '', '', 'W3e (early welfare) held back: phone heard ' + heard.mins.toFixed(1) +
                        ' min ago (sent only after more than ' + quiet + ' min of silence) - looked at again each minute until the check at ' + d.wIso);
            }
            return;   // not decided: no claim
        }
        heardNote = heard.note;
        if (!_warnBudgetTake_(ctx.settings.workerWarningDailyCap)) skip = 'daily cap reached (' + ctx.settings.workerWarningDailyCap + ')';
    }
    const val = _welfareMemWrite_(sheet, rowNum, d.wIso, toks.concat([skip ? 'Ex' : 'E']), '', worker);
    if (skip) { _audit_('warn:skip', worker, rowNum, status, '', '', '', 'W3e (early welfare) not sent: ' + skip); return; }
    if (!val) return;   // not recorded = not sent (an unrecorded push would repeat every minute)
    warns.push({ worker: worker, rowNum: rowNum, w: 3, early: true, topic: topic, dueIso: d.wIso, welfareIso: d.wIso,
                 alertIso: d.wIso, loc: String(entry[12] == null ? '' : entry[12]), isTrip: false,
                 click: ctx.settings.workerAppUrl, heardNote: heardNote });
}

/** __50_: the welfare fields for the alert wording. job unchanged when wf is null. */
function _welfareJob_(job, wf) {
    if (!wf || !job || !job.payload) return job;
    job.payload['Visit Due'] = job.payload['Anticipated Departure Time'] || '';
    job.payload['Anticipated Departure Time'] = wf.effIso;
    job.payload['Welfare Missed At'] = wf.wIso;
    return job;
}

/**
 * __50_ (R03): is this phone post a missed welfare check? WELFARE_MISSED always (the phone asked and nobody answered); an old
 * phone's OVERDUE ALARM only before the due time, on a site visit, while WELFARE_CHECKS is On (a Critical Timing one that
 * was merged into a BREACH is not). Never while col K holds EMERGENCY / PANIC / SOS / DURESS (already alerted).
 */
function _welfareMissPost_(incoming, p, rowData, ts) {
    const s = String(incoming || '').trim().toUpperCase();
    if (_alarmRank_(String(rowData[10] || '')) >= 3) return false;
    if (s === 'WELFARE_MISSED') return true;
    if (s.indexOf('OVERDUE ALARM') < 0 || String(p['Alarm Status'] || '').toUpperCase().indexOf('OVERDUE ALARM') < 0) return false;
    const due = _alertDue_(rowData[20]);
    if (!due || ts.getTime() >= due.getTime()) return false;
    if (String(rowData[11] || '').indexOf('Travel to') > -1 || String(rowData[10] || '').toUpperCase().indexOf('TRAVEL') > -1) return false;
    return _settings_().welfareChecks === true;
}

/**
 * __50_ (R03): a missed welfare check reported by the phone, inside doPost (lock held). Records the miss (col AE M) and sends
 * ladder step 1 now - standard: tier 1 to the main contact; Critical Timing: BREACH to both - claimed in col AA first, so the
 * checker never sends it again (it re-sends once only if the send is never confirmed). Returns true when the welfare path
 * handled it (escalation started, or already running), false when it could not (the caller records the post as before).
 */
function _welfareMissFromPhone_(sheet, rowNum, worker, ts, incoming) {
    try {
        const row = sheet.getRange(rowNum, 1, 1, _readWidth_(sheet)).getValues()[0];
        if (_welfareActive_(row)) {
            _audit_('welfare:missed-again', worker, rowNum, row[10], '', incoming, '',
                    'the phone reported a missed welfare check while that escalation is already running - nothing more sent');
            return true;
        }
        const dueU = _alertDue_(row[20]);
        if (!dueU) return false;
        const isCritical = String(row[11] || '').indexOf('[CRITICAL_TIMING]') > -1;
        const set = _settings_();
        const d = _welfareDueInfo_(row[WELFARE_DUE_COL - 1]);
        const wIso = d ? d.wIso : new Date(ts.getTime() - set.welfareGraceMins * 60000).toISOString();
        const missMs = ts.getTime();
        const effMs = Math.min(dueU.getTime(), isCritical ? missMs : missMs - _graceMinutes_() * 60000);
        if (effMs >= dueU.getTime()) return false;
        const effIso = new Date(effMs).toISOString();
        const m = _welfareMemInfo_(row[WELFARE_MEM_COL - 1]);
        const toks = (m.has && m.wIso === wIso) ? m.tokens.filter(function (t) { return t !== 'M'; }) : [];
        _welfareMemWrite_(sheet, rowNum, wIso, toks.concat(['M']), effIso, worker);
        _audit_('welfare:missed', worker, rowNum, row[10], '', incoming, '', 'the phone reported a welfare check not answered (' + incoming +
                ') - ' + (isCritical ? 'Critical Timing step 1 to both contacts' : 'standard tier 1 to the main contact') + ' now; effective due ' + effIso + ' (phone)');
        const st = isCritical ? LADDER_STATUSES[0] : LADDER_STD_STATUSES[0];
        const claimVal = _ladderMemClaim_(sheet, rowNum, new Date(effMs), 1, 'welfare', worker, isCritical ? null : LADDER_STD_LABELS);
        const job = _welfareJob_(_escalationWrite_(sheet, row, st, isCritical, rowNum), { wIso: wIso, effIso: effIso });
        const mark = { worker: worker, rowNum: rowNum, claimVal: claimVal };
        _sendOrQueue_('welfare-alerts', function () {
            triggerAlerts(job.payload, job.type);
            if (claimVal) _withShortLock_('welfare:mark-sent', function (got) {
                if (!got) return;   // unmarked: the checker re-sends it once after 3 minutes (a duplicate beats a miss)
                const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
                if (sh) _ladderMarkSent_(sh, mark);
            });
        });
        return true;
    } catch (e) {
        _audit_('welfare:miss-FAILED', worker, rowNum, '', '', incoming, '', String(e).substring(0, 200));
        return false;
    }
}

/**
 * __50_ (R03): a WELFARE_OK on an open visit row (rowData = the row as read before this post). Never while col K holds
 * DURESS / PANIC / SOS. After a miss (escalation running): All Clear to whoever was alerted (the visit is still monitored),
 * col K back to the visit status, the escalation ended, next welfare time set. Otherwise: next welfare time = now + interval.
 */
function _welfareOk_(sheet, rowNum, rowData, p, ts, worker) {
    try {
        if (_alarmRank_(String(rowData[10] || '')) >= 4) return;
        const d = _welfareDueInfo_(rowData[WELFARE_DUE_COL - 1]);
        const mins = _welfareMins_(p['Welfare Interval']) || (d ? d.mins : null);
        const act = _welfareActive_(rowData);
        if (!act) {
            if (d && mins) _welfareDueSet_(sheet, rowNum, new Date(ts.getTime() + mins * 60000), mins, worker);
            return;
        }
        const aud = _alertAudience_(rowData);
        if (_alarmRank_(String(rowData[10] || '')) >= 2) {
            sheet.getRange(rowNum, 11).setValue(String(rowData[11] || '').indexOf('Travel to') > -1 ? 'TRAVELLING' : 'ARRIVED');
        }
        _welfareMemWrite_(sheet, rowNum, '', null, '', worker);
        if (mins) _welfareDueSet_(sheet, rowNum, new Date(ts.getTime() + mins * 60000), mins, worker);
        else _welfareDueSet_(sheet, rowNum, null, null, worker);
        const cur = String(sheet.getRange(rowNum, 12).getValue() || '');
        sheet.getRange(rowNum, 12).setValue((cur + '\n[WELFARE CLEAR ' + _fmtLocal_(ts, 'h:mm:ss a') + '] Welfare check answered after it was missed - ' +
                                             (aud === 'none' ? 'no contact had been alerted yet.' : 'All Clear sent.')).trim());
        _audit_('welfare:cleared', worker, rowNum, rowData[10], String(rowData[11] || '').indexOf('Travel to') > -1 ? 'TRAVELLING' : 'ARRIVED', 'WELFARE_OK', p.idempotencyKey,
                'WELFARE_OK after a missed welfare check - escalation ended; All Clear to ' + (aud === 'none' ? 'nobody (none sent yet)' : aud === 'primary' ? 'the main contact' : 'both contacts') +
                (mins ? '; next welfare check in ' + mins + ' min' : ''));
        if (aud !== 'none') {
            const acP = Object.assign({}, p);
            _sendOrQueue_('allclear', function () { _sendAllClear_(acP, true, aud); });
        }
    } catch (e) { _audit_('welfare:ok-FAILED', worker, rowNum, '', '', 'WELFARE_OK', p && p.idempotencyKey, String(e).substring(0, 200)); }
}

/** __50_ (R03): a PIN clear that restored the visit: end any welfare escalation (the All Clear is the PIN clear's) and set the next welfare time. */
function _welfareAfterPinClear_(sheet, rowNum, rowData, ts, worker) {
    try {
        const m = _welfareMemInfo_(rowData[WELFARE_MEM_COL - 1]);
        const d = _welfareDueInfo_(rowData[WELFARE_DUE_COL - 1]);
        if (!m.has && !d) return;
        const act = _welfareActive_(rowData);
        if (m.has) _welfareMemWrite_(sheet, rowNum, '', null, '', worker);
        if (d && d.mins) _welfareDueSet_(sheet, rowNum, new Date(ts.getTime() + d.mins * 60000), d.mins, worker);
        if (act) _audit_('welfare:cleared', worker, rowNum, rowData[10], '', 'USER_SAFE_CONFIRMED', '', 'PIN clear ended the missed-welfare escalation' +
                         (d && d.mins ? '; next welfare check in ' + d.mins + ' min' : ''));
    } catch (e) { _audit_('welfare:pin-FAILED', worker, rowNum, '', '', '', '', String(e).substring(0, 200)); }
}

/** __50_ (R03): the Health email cell for welfare checks. */
function _welfareHealthHtml_() {
    try {
        const set = _settings_();
        if (!set.welfareChecks) return '<strong>Off</strong> - no server welfare checks (switch on with WELFARE_CHECKS).';
        return '<strong>On</strong> - a welfare check not answered within ' + set.welfareGraceMins + ' min alerts the contacts (needs worker __24_ or later ' +
               'to send the interval; an older phone only reports its own missed checks).';
    } catch (e) { return 'unavailable'; }
}

// ============================================================================
// __51_ (session 102): R55 Travel Report "Distance method" + R63 site-safety upload fix (F101-2).
// Added at the end of the file by patch51.py. updateSiteEmergencyProcedures() replaces the old function of the same name.
// ============================================================================

const PROCEDURES_HISTORY_SHEET   = 'Procedures History';
const PROCEDURES_HISTORY_HEADERS = ['Time (UTC)', 'Time (local)', 'Site', 'Company', 'Sites Row', 'Worker', 'Previous Links', 'New Links', 'Matched By'];

/**
 * R55: plain words for the worker app's _distMethod value (road-trail, trail-crow, road, crow, none; any of them may carry
 * "+speed-floor" when the app raised a too-low figure to the minimum worked out from the phone's speed). Unknown values
 * are shown as they are, so a new method never hides.
 */
function _distMethodLabel_(m) {
  let key = String(m === undefined || m === null ? '' : m).trim();
  if (!key) return '';
  let floored = false;
  if (/\+speed-floor$/i.test(key)) { floored = true; key = key.replace(/\+speed-floor$/i, ''); }
  const _full = key;   // __69_ (S132-3): an unknown value is still shown as it is
  key = key.replace(/\s*\([^()]*\)\s*$/, '').trim();   // __69_ (S132-3): a trailing note such as "(trail looked inflated)"
  const labels = {
    'road-trail': 'Road route along the GPS trail',
    'trail-crow': 'Straight lines along the GPS trail',
    'road':       'Road route, start to end',
    'crow':       'Straight line, start to end',
    'none':       'Not measured - entered by the worker',
    'road-a-to-b':    'Road route, start to end (the GPS trail looked too long)',                      // __69_ (S132-3)
    'trail-crow+10%': 'Straight lines along the GPS trail, plus 10% (the trail looked too long)'
  };
  const lk = key.toLowerCase();
  const base = labels.hasOwnProperty(lk) ? labels[lk] : _full;
  return floored ? base + ' (raised to the minimum worked out from speed)' : base;
}

/** R63: compare site and company names the way a person would - case, spacing and surrounding blanks do not matter. */
function _procNorm_(v) { return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().toLowerCase(); }

/**
 * R63 (F101-2): where does this upload say it belongs? The worker app never sent siteName / companyName / photos[] (the
 * old code read only those, so no upload ever matched). Order of trust:
 *   1. explicit siteName (+ companyName) - for a later worker build;
 *   2. the form's own Site Name / Company Name fields (the app fills them in from the site the panel was opened for);
 *   3. Location Name, "Company - Site" - the visit or the selected site tile (the least certain).
 * The first source that names a site is the only one used: if it matches nothing the upload is refused, never moved on to
 * a weaker source (that could file the procedures under the wrong site).
 * Returns { how, tries: [ { site, company } ] } or null when the upload names no site.
 */
function _procCandidates_(payload) {
  const str = function (v) { return String(v === undefined || v === null ? '' : v).trim(); };
  if (str(payload.siteName)) return { how: 'siteName field', tries: [{ site: str(payload.siteName), company: str(payload.companyName) }] };
  let fs = '', fc = '';
  Object.keys(payload).forEach(function (key) {
    const kl = key.toLowerCase().replace(/[\s_:]+/g, ' ').trim();
    if (!fs && (kl === 'site name' || kl === 'site') && str(payload[key])) fs = str(payload[key]);
    if (!fc && (kl === 'company name' || kl === 'company') && str(payload[key])) fc = str(payload[key]);
  });
  if (fs) return { how: 'form fields', tries: [{ site: fs, company: fc }] };
  const ln = str(payload['Location Name']);
  if (!ln) return null;
  const tries = [];
  let at = ln.indexOf(' - ');
  while (at > -1) {   // "Company - Site": every " - " could be the split (either name may contain one)
    tries.push({ company: ln.substring(0, at).trim(), site: ln.substring(at + 3).trim() });
    at = ln.indexOf(' - ', at + 1);
  }
  tries.push({ site: ln, company: '' });   // a site with no company is sent as the bare site name
  return { how: 'Location Name', tries: tries };
}

/**
 * R63 (F101-2): save the photos of an "Update Site Procedures" form as the site's safety information (Sites col J).
 * A new upload REPLACES the old (Russell, 25 Oct), but the old links are ARCHIVED FIRST in the append-only "Procedures
 * History" tab, and nothing is ever replaced when anything is wrong:
 *   no site named / no match / more than one company with that site name -> refused;
 *   no photo, or a photo that could not be saved to Drive                  -> refused (never blank or half-replace a cell);
 *   the archive row cannot be written                                      -> refused (the old links stay).
 * Every refusal writes an Audit row (procedures:*) and the form itself is still saved by handleWorkerPost. Drive photos are
 * never deleted, so every archived link keeps working. Returns { status, message?, links?, rows? }.
 * Photos are saved again by handleWorkerPost into the worker's visit/forms record - two Drive files per photo (accepted).
 */
function updateSiteEmergencyProcedures(payload) {
  const worker = String(payload['Worker Name'] || '');
  const fail = function (src, msg) {
    _audit_(src, worker, '', '', '', 'PROCEDURES_UPDATED', payload.idempotencyKey, msg);
    return { status: 'error', message: msg };
  };
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const siteSheet = ss.getSheetByName('Sites');
    if (!siteSheet) return fail('procedures:no-sites-tab', 'Sites tab not found - nothing saved');
    const data = siteSheet.getDataRange().getValues();
    const headers = (data[0] || []).map(function (h) { return String(h === undefined || h === null ? '' : h).trim(); });

    // 1. The Emergency Procedures column (the app reads Sites col J). Never guess a new column.
    let colIdx = headers.indexOf('Emergency Procedures');
    if (colIdx === -1) {
      if (!headers[9]) { siteSheet.getRange(1, 10).setValue('Emergency Procedures'); colIdx = 9; }
      else return fail('procedures:no-column', 'Sites tab has no "Emergency Procedures" column and col J is in use - nothing saved');
    }
    let siteCol = headers.indexOf('Site Name');   if (siteCol === -1) siteCol = 3;
    let compCol = headers.indexOf('Company Name'); if (compCol === -1) compCol = 2;

    // 2. Which site? (see _procCandidates_)
    const cand = _procCandidates_(payload);
    if (!cand) return fail('procedures:no-site', 'the upload names no site - nothing saved');
    let rowsHit = [], used = null;
    for (let t = 0; t < cand.tries.length && !rowsHit.length; t++) {
      const want = cand.tries[t];
      for (let i = 1; i < data.length; i++) {
        if (_procNorm_(data[i][siteCol]) !== _procNorm_(want.site)) continue;
        if (want.company && _procNorm_(data[i][compCol]) !== _procNorm_(want.company)) continue;
        rowsHit.push(i + 1);
      }
      if (rowsHit.length) used = want;
    }
    if (!rowsHit.length) {
      return fail('procedures:no-match', 'no site matched ' + cand.tries.map(function (w) { return '"' + (w.company ? w.company + ' - ' : '') + w.site + '"'; }).join(' / ') +
                  ' (found by ' + cand.how + ') - nothing saved');
    }
    const companies = {};
    rowsHit.forEach(function (r) { companies[_procNorm_(data[r - 1][compCol])] = true; });
    if (Object.keys(companies).length > 1) {
      return fail('procedures:ambiguous', 'the site name "' + used.site + '" belongs to more than one company and the upload does not say which - nothing saved');
    }

    // 3. Photos: all of them must be saved, or nothing is replaced.
    const photoKeys = ['Photo 1', 'Photo 2', 'Photo 3', 'Photo 4'].filter(function (kk) { return payload[kk]; });
    if (!photoKeys.length) return fail('procedures:no-photos', 'the upload has no photos - existing safety information left as it is');
    const links = [];
    for (let q = 0; q < photoKeys.length; q++) {
      const link = saveImage(payload[photoKeys[q]], worker);
      if (!/^https?:\/\//i.test(String(link || ''))) {
        return fail('procedures:photo-FAILED', photoKeys[q] + ' could not be saved to Drive (' + String(link || 'no link').substring(0, 80) + ') - existing safety information left as it is');
      }
      links.push(link);
    }
    const newCell = links.join(', ');

    // 4. Archive the old links FIRST. If this cannot be written, nothing is replaced.
    const siteName = String(data[rowsHit[0] - 1][siteCol] || '').trim();
    const compName = String(data[rowsHit[0] - 1][compCol] || '').trim();
    try {
      let hist = ss.getSheetByName(PROCEDURES_HISTORY_SHEET);
      if (!hist) {
        hist = ss.insertSheet(PROCEDURES_HISTORY_SHEET);
        hist.appendRow(PROCEDURES_HISTORY_HEADERS);
        try { hist.setFrozenRows(1); } catch (_) {}
      }
      const now = new Date();
      rowsHit.forEach(function (r) {
        hist.appendRow(_cellRow_([now.toISOString(), _localCell_(now), siteName, compName, r, worker,
                        String(data[r - 1][colIdx] === undefined || data[r - 1][colIdx] === null ? '' : data[r - 1][colIdx]), newCell, cand.how]));
      });
    } catch (herr) {
      return fail('procedures:archive-FAILED', 'could not write the Procedures History tab (' + String(herr).substring(0, 120) + ') - existing safety information left as it is');
    }

    // 5. Replace.
    rowsHit.forEach(function (r) { siteSheet.getRange(r, colIdx + 1).setValue(newCell); });
    _audit_('procedures:updated', worker, '', '', '', 'PROCEDURES_UPDATED', payload.idempotencyKey,
            'site "' + siteName + '" company "' + compName + '" Sites row(s) ' + rowsHit.join(',') + ' - ' + links.length + ' photo(s); matched by ' + cand.how + '; old links archived in ' + PROCEDURES_HISTORY_SHEET);
    return { status: 'success', links: links, rows: rowsHit };
  } catch (err) {
    return fail('procedures:error', 'unexpected error (' + String(err).substring(0, 160) + ') - nothing saved');
  }
}

/**
 * __51_ (F102-1, session 102, Opus): an extend restarts a welfare check whose time has already passed. A check at or after
 * the visit's due time is skipped (correctly), but once the worker extended, that old check time was suddenly "before the
 * new due time" and long past, so the checker alerted the main contact at once - "WELFARE CHECK NOT ANSWERED" caused by
 * nothing but an extend (60-minute visit, 60-minute checks, overdue, extend). An extend is proof the worker is there: the
 * next check becomes now + interval. A check still ahead is kept; a running missed-check escalation is NOT ended (R64
 * item 10 - only "I'm OK", a PIN clear or departing end it). Worker __24_ restarts its own clock the same way. Never throws.
 */
function _welfareAfterExtend_(sheet, rowNum, rowData, ts, worker) {
    try {
        const d = _welfareDueInfo_(rowData[WELFARE_DUE_COL - 1]);
        if (!d || !d.mins) return;
        if (_welfareActive_(rowData)) return;
        if (d.wMs > ts.getTime()) return;
        if (_welfareDueSet_(sheet, rowNum, new Date(ts.getTime() + d.mins * 60000), d.mins, worker)) {
            _audit_('welfare:restarted', worker, rowNum, rowData[10], '', 'EXTENDED', '', 'extend: the welfare check due ' + d.wIso +
                    ' had already passed - next check in ' + d.mins + ' min (F102-1)');
        }
    } catch (e) { _audit_('welfare:extend-FAILED', worker, rowNum, '', '', '', '', String(e).substring(0, 200)); }
}

/**
 * __51_ (R55 phase 2, Russell 27 Oct): worker __24_ also records the distance the app CALCULATED (_distCalcKm). When the
 * figure in the report differs from it, the method column says the worker changed it. '' when there is nothing to say.
 */
function _distEditedNote_(calcRaw, dist) {
    const c = parseFloat(calcRaw);
    if (isNaN(c) || typeof dist !== 'number' || isNaN(dist)) return '';
    if (Math.abs(c - dist) < 0.05) return '';
    return ' - edited by the worker (app calculated ' + c.toFixed(2).replace(/\.?0+$/, '') + ' km)';
}

// ==========================================
// __55_ (session 107): R75 - URGENT BROADCAST BY NTFY
// ==========================================
// Design: claude/S107_R75_design.md (decisions D1-D4 agreed by Russell, 29 Oct 2026).
//   - A broadcast needs the MASTER key (F107-1). Before __55_ the worker key was accepted too.
//   - URGENT and EMERGENCY broadcasts are also pushed to each targeted worker's own topic (Staff col J). NORMAL stays in-app.
//   - Target: ALL or one group from Staff col D. Workers are picked with _targetMatch_, the rule the sync uses, so the push
//     and the in-app notice reach exactly the same people. Inactive staff are left out.
//   - D1: no push to a worker whose latest visit is open with DURESS, PANIC or SOS in col K (they raised it, perhaps
//     covertly). Overdue and missed-welfare alarms DO get it. The held-back worker still gets the notice in the app.
//   - Not counted against WORKER_WARNING_DAILY_CAP and never blocked by it (R75 decision 4). The same text, priority and
//     target within BROADCAST_DUP_MS is refused (F107-7 - a double click would push twice to every phone).
//   - Sends run after the script lock is released; one retry each. The result goes to Notices col J "Pushed".
const BROADCAST_PUSHED_COL = 10;        // Notices col J "Pushed" - what happened to the phone alerts (__55_)
const BROADCAST_DUP_MS     = 120000;    // the same broadcast is refused for 2 minutes
const BROADCAST_MAX_CHARS  = 500;       // the Monitor box allows 500
const BROADCAST_HOLD_RE    = /DURESS|PANIC|SOS/;   // D1: worker-raised alarms - no push while one is open
const NOTICES_HEADERS      = ['Date', 'ID', 'Priority', 'Title', 'Content', 'Sender', 'Status', 'Target', 'Acknowledged By', 'Pushed'];

/**
 * __55_ (R75): the targeting rule shared by the sync (getSyncData) and the broadcast push. Unchanged from the sync's
 * own copy: targetStr is a comma list of "all", worker names and group names; name is the worker name in lower case;
 * groups is the worker's Staff col D in lower case.
 */
function _targetMatch_(targetStr, name, groups) {
    const allowed = (targetStr || "").toString().toLowerCase().split(',').map(s => s.trim());
    if (allowed.includes("all")) return true;
    if (allowed.includes(name)) return true;
    const myGroups = String(groups || '').split(',').map(s => s.trim()).filter(g => g !== "");
    return myGroups.some(g => allowed.includes(g));
}

/** __55_ (R75): the group names in Staff col D, first spelling kept, sorted. Never throws. */
function _staffGroups_(stData) {
    const seen = Object.create(null), out = [];
    (stData || []).forEach(function (r, i) {
        if (i === 0) return;
        String(r[3] == null ? '' : r[3]).split(',').forEach(function (g) {
            const t = g.trim(), key = t.toLowerCase();
            if (!t || key === 'all' || seen[key]) return;
            seen[key] = true; out.push(t);
        });
    });
    return out.sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0; });
}

/** __55_ (R75): latest Visits col K per worker (lower-case name), from the last 500 rows. Read once per broadcast. */
function _latestStatusByWorker_() {
    const out = Object.create(null);
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
    if (!sh) return out;
    if (sh.getLastRow() < 2) return out;
    // __59_ (P2-8): the shared row finder rule over the whole sheet (was: last 501 rows, records not skipped).
    _rfInvalidate_();
    const s = _rfSnap_(sh);
    const m = _rfScan_(s.n, function (i) { return s.ac[i][2]; }, function (i) { return s.ac[i][0]; }, function (i) { return s.k[i][0]; });
    for (const n in m) out[n] = String(s.k[m[n]][0] == null ? '' : s.k[m[n]][0]).toUpperCase();
    return out;
}

/** __55_ (R75): why a worker gets no push (D1), or ''. Only an OPEN latest visit with a worker-raised alarm holds it back. */
function _broadcastHoldReason_(st) {
    const s = String(st || '').toUpperCase();
    if (!s) return '';
    if (s.includes('DEPARTED') || s.includes('COMPLETED') || s.includes('DATA_ENTRY_ONLY') || s.includes('USER_SAFE')) return '';
    const m = BROADCAST_HOLD_RE.exec(s);
    return m ? m[0] : '';
}

/** __55_: a short, stable hash for the duplicate guard (not security). */
function _bcHash_(s) {
    let h = 5381;
    const t = String(s);
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return h.toString(36);
}

/**
 * Broadcast from the Monitor (action 'broadcast'). __55_ (R75): master key only; target ALL or one Staff group; URGENT and
 * EMERGENCY are pushed to the targeted workers' phones after the lock is released. Runs inside the doPost lock.
 */
function handleBroadcast(p) {
    try {
        if (String(p.key) !== String(CONFIG.MASTER_KEY)) {   // F107-1: the worker key is in every worker's config.json
            _audit_('broadcast:refused', '', '', '', '', '', '', 'not the master key - broadcasts come from the Monitor only');
            return { status: 'error', message: 'Broadcasts need the master key.' };
        }
        const content = String(p.message == null ? '' : p.message).trim().substring(0, BROADCAST_MAX_CHARS);
        if (content.length < 5) return { status: 'error', message: 'Message too short (at least 5 characters).' };
        const pr0 = String(p.priority || '').trim().toUpperCase();
        const priority = (pr0 === 'URGENT' || pr0 === 'EMERGENCY') ? pr0 : 'NORMAL';
        const push = priority !== 'NORMAL';

        const ss = SpreadsheetApp.getActiveSpreadsheet();
        const st = ss.getSheetByName('Staff');
        const stData = st ? st.getDataRange().getValues() : [];

        // Target: ALL, one group that exists in Staff col D, or one active worker (any case). Anything else is refused - a
        // typo must not silently reach nobody. __56_: a group wins over a worker of the same name (_staffPeople_ leaves those out; the sync/push rule
        // also matches a worker of that exact name, so the notice and the push stay the same people).
        const tRaw = String(p.target == null ? '' : p.target).trim();
        let target = 'ALL';
        if (tRaw && tRaw.toLowerCase() !== 'all') {
            const g = _staffGroups_(stData).filter(function (x) { return x.toLowerCase() === tRaw.toLowerCase(); })[0]
                   || _staffPeople_(stData).filter(function (x) { return x.name.toLowerCase() === tRaw.toLowerCase(); }).map(function (x) { return x.name; })[0];
            if (!g) {
                _audit_('broadcast:refused', '', '', '', '', '', '', 'unknown group or worker "' + tRaw.substring(0, 60) + '"');
                return { status: 'error', message: 'Unknown group or worker: ' + tRaw.substring(0, 60) };
            }
            target = g;
        }

        // F107-7: the same broadcast twice within 2 minutes (a double click) is refused.
        const cache = CacheService.getScriptCache();
        const dupKey = 'BCDUP_' + _bcHash_(priority + '|' + target.toLowerCase() + '|' + content);
        let dup = false;
        try { dup = cache.get(dupKey) === '1'; } catch (_) {}
        if (dup) {
            _audit_('broadcast:duplicate', '', '', '', '', '', '', priority + ' to ' + target + ' - the same message was sent less than 2 minutes ago; not sent again');
            return { status: 'error', message: 'The same broadcast was sent less than 2 minutes ago.' };
        }

        let sheet = ss.getSheetByName('Notices');
        if (!sheet) {
            sheet = ss.insertSheet('Notices');
            sheet.appendRow(NOTICES_HEADERS);
        } else {
            try {
                const h = sheet.getRange(1, BROADCAST_PUSHED_COL);
                if (!String(h.getValue() || '').trim()) h.setValue(NOTICES_HEADERS[BROADCAST_PUSHED_COL - 1]);
            } catch (_) {}
        }
        const id = 'BC-' + Date.now().toString(36).toUpperCase();
        sheet.appendRow([new Date(), id, priority, 'Broadcast from HQ', content, p.source || 'Monitor', 'Active', target, '',
                         push ? 'sending...' : 'in the app only (Normal)']);
        try { cache.put(dupKey, '1', Math.round(BROADCAST_DUP_MS / 1000)); } catch (_) {}

        if (!push) {
            _audit_('broadcast:saved', '', '', '', '', '', '', id + ' NORMAL to ' + target + ' - in the app only');
            return { status: 'success', id: id };
        }

        // Who: active staff the target reaches. A topic = a push; no topic = in the app only; D1 = held back.
        const latest = _latestStatusByWorker_();
        const send = [], noTopic = [], held = [];
        stData.forEach(function (r, i) {
            if (i === 0) return;
            const name = String(r[0] == null ? '' : r[0]).trim();
            if (!name) return;
            if (String(r[2] || '').trim().toLowerCase() === 'inactive') return;
            if (!_targetMatch_(target, name.toLowerCase(), String(r[3] == null ? '' : r[3]).toLowerCase())) return;
            const hold = _broadcastHoldReason_(latest[name.toLowerCase()]);
            if (hold) { held.push(name + ' (' + hold + ')'); return; }
            const topic = String(r[WORKER_TOPIC_COL - 1] == null ? '' : r[WORKER_TOPIC_COL - 1]).trim();
            if (topic && _topicOk_(topic)) send.push({ name: name, topic: topic }); else noTopic.push(name);
        });
        const total = send.length + noTopic.length + held.length;
        if (held.length) {
            _audit_('broadcast:held', '', '', '', '', '', '', id + ' not pushed to ' + held.join(', ') +
                    ' - an alarm the worker raised is open (hard rule); the notice is still in their app');
        }

        const isEm = priority === 'EMERGENCY';
        const title = (isEm ? 'EMERGENCY' : 'URGENT') + ' from HQ';
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? String(CONFIG.ORG_NAME).trim() : '';
        const body = (org ? org + ' HQ:\n' : '') + content + '\n\nOpen the safety app and slide Acknowledge. Can\'t see it? Close the app fully, then open it again.';
        const click = _settings_().workerAppUrl;
        _sendOrQueue_('broadcast ' + id, function () { _broadcastSend_(id, priority, target, title, body, isEm, click, send, noTopic, held, total); });
        _audit_('broadcast:queued', '', '', '', '', '', '', id + ' ' + priority + ' to ' + target + ': ' + send.length + ' to push, ' +
                noTopic.length + ' without phone alerts, ' + held.length + ' held back');
        return { status: 'success', id: id, pushTo: send.length };
    } catch (err) {
        console.error('handleBroadcast error: ' + err);
        _audit_('broadcast:error', '', '', '', '', '', '', String(err).substring(0, 200));
        return { status: 'error', message: err.toString() };
    }
}

/**
 * __55_ (R75): push one broadcast - lock released. One retry per worker after 2 s. Then Notices col J gets the result
 * under a short lock. Never throws (a throw would make doPost reply error for a broadcast that is already saved).
 */
function _broadcastSend_(id, priority, target, title, body, isEm, click, send, noTopic, held, total) {
    const failed = [];
    let ok = 0;
    const t0 = Date.now();
    send.forEach(function (w) {
        let r = null;
        try { r = _sendNtfy(w.topic, title, body, isEm ? 'urgent' : 'high', isEm ? 'rotating_light' : 'warning', click ? { click: click } : null); } catch (_) {}
        if (!(r && r.ok)) {
            try { Utilities.sleep(2000); } catch (_) {}
            try { r = _sendNtfy(w.topic, title, body, isEm ? 'urgent' : 'high', isEm ? 'rotating_light' : 'warning', click ? { click: click } : null); } catch (_) { r = null; }
        }
        if (r && r.ok) ok++; else failed.push(w.name);
    });
    const parts = ['pushed ' + ok + ' of ' + total];
    if (held.length) parts.push('held back (in an alarm): ' + held.join(', '));
    if (noTopic.length) parts.push('no phone alerts: ' + noTopic.join(', '));
    if (failed.length) parts.push('failed: ' + failed.join(', '));
    const result = parts.join(' | ');
    _audit_(failed.length ? 'broadcast:sent-FAILED' : 'broadcast:sent', '', '', '', '', '', '', id + ' ' + priority + ' to ' + target + ' - ' +
            result + ' (' + (Date.now() - t0) + 'ms)');
    _withShortLock_('broadcast-result', function () {
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Notices');
        if (!sh) return;
        const ids = sh.getRange(1, 2, sh.getLastRow(), 1).getValues();
        for (let i = ids.length - 1; i >= 1; i--) {
            if (String(ids[i][0]) === id) { sh.getRange(i + 1, BROADCAST_PUSHED_COL).setValue(result); return; }
        }
    });
}

/**
 * __55_ (R75): extra fields for the Monitor feed - groups (Staff col D) for the "Send to" list, and the last 10 notices
 * with what was pushed and who acknowledged. getDashboardData itself is unchanged. Never throws.
 */
function _dashboardExtras_(out) {
    try {
        try {   // __60_ (F116-5): for a Monitor banner when the engine stops (the Monitor ignores fields it does not know)
            const _eg = _engineAge_(new Date());
            out.engine = { level: _eg.level, ageMin: _eg.ageMin === null ? null : Math.round(_eg.ageMin * 10) / 10,
                           lastRun: _eg.time ? _eg.time.toISOString() : '' };
        } catch (_) {}
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        try {
            const st = ss.getSheetByName('Staff');
            const sd = st ? st.getDataRange().getValues() : [];
            out.groups = _staffGroups_(sd);
            out.staff = _staffPeople_(sd);   // __56_: for the Send to list (name + has phone alerts; never the topic)
        } catch (e) { out.groups = []; out.staff = []; }
        const notices = [];
        try {
            const sh = ss.getSheetByName('Notices');
            if (sh && sh.getLastRow() > 1) {
                const last = sh.getLastRow(), start = Math.max(2, last - 9);
                const data = sh.getRange(start, 1, last - start + 1, BROADCAST_PUSHED_COL).getValues();
                for (let i = data.length - 1; i >= 0; i--) {
                    const r = data[i];
                    if (!r[1]) continue;
                    const d = new Date(r[0]);
                    notices.push({ date: isNaN(d.getTime()) ? '' : d.toISOString(), id: String(r[1]), priority: String(r[2] || ''),
                                   target: String(r[7] || 'ALL'), text: String(r[4] || '').substring(0, 60), status: String(r[6] || ''),
                                   acks: String(r[8] || ''), pushed: String(r[9] || '') });
                }
            }
        } catch (e) {}
        out.notices = notices;
    } catch (e) {}
    return out;
}

// ==========================================
// __56_ (session 107): individual broadcast targets, site contact in the Monitor feed
// ==========================================
/**
 * __56_ (R75 follow-up): the people HQ can pick one by one in the Monitor's "Send to" list - active staff only, with
 * whether they have phone alerts (a valid topic in Staff col J; the topic itself is never sent). Left out: a blank name,
 * a name with a comma (the notice target is a comma list, so it could not be told apart), "all", and a name that is also
 * a group (the group wins - picking it targets the group). Sorted by name. Never throws.
 */
function _staffPeople_(stData) {
    const out = [];
    try {
        const groups = Object.create(null);
        _staffGroups_(stData).forEach(function (g) { groups[g.toLowerCase()] = true; });
        const seen = Object.create(null);
        (stData || []).forEach(function (r, i) {
            if (i === 0) return;
            const name = String(r[0] == null ? '' : r[0]).trim(), key = name.toLowerCase();
            if (!name || name.indexOf(',') >= 0 || key === 'all' || groups[key] || seen[key]) return;
            if (String(r[2] || '').trim().toLowerCase() === 'inactive') return;
            seen[key] = true;
            const topic = String(r[WORKER_TOPIC_COL - 1] == null ? '' : r[WORKER_TOPIC_COL - 1]).trim();
            out.push({ name: name, alerts: !!(topic && _topicOk_(topic)) });
        });
        out.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0; });
    } catch (e) {}
    return out;
}

// ==========================================
// __57_ (session 108): THE LIGHT NOTICE CHECK
// ==========================================
// Why: a phone left open on a visit (screen dim or not) never asked for notices, and a full sync is big (sites, forms,
// form templates, notices). The phone now asks this tiny question every few minutes and on waking, and does the full sync
// only when the answer changed. Design: Russell, 30 Oct 2026 ("cheap A and the cheaper B").
//   - Read only in __57_ to __61_. __62_ (F126-1): it also stamps Visits col AF ("Last Heard") for the worker's open visit
//     when the registered phone asks (_noticeHeard_). No Audit row unless the stamp was slow or failed.
//   - Same keys as the sync (master or worker key), same worker gate (a name in Staff, not Inactive), same filter (Status
//     exactly 'Active', Target through _targetMatch_ - the rule the sync and the broadcast push share), same newest-first
//     walk and the same limit of 10. So "the ids this answers" are exactly the ids of the sync's meta.noticeHistory.
//   - It returns ids only - never a title or the text - so it is a few hundred bytes.
const NOTICE_CHECK_MAX = 10;   // the sync's own limit on noticeHistory

/**
 * __57_: the ids of the Active notices this worker may see, newest first, at most 10 - the same list the sync would put in
 * meta.noticeHistory. Errors are the sync's own ("Access Denied." for an unknown or Inactive worker). Never throws.
 */
function handleNoticeCheck_(workerName, deviceId, isHQ) {
    try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        const stSheet = ss.getSheetByName('Staff');
        if (!stSheet) return { status: 'error', message: 'Staff sheet missing.' };
        const name = (workerName || '').toString().toLowerCase().trim();
        const stData = stSheet.getDataRange().getValues();
        let found = false, groups = '', staffRow = null, staffName = '';   // __62_ (F126-1): the row, for the heard stamp
        for (let i = 1; i < stData.length; i++) {
            if ((stData[i][0] || '').toString().toLowerCase().trim() === name) {
                if ((stData[i][2] || '').toString().trim().toLowerCase() === 'inactive') return { status: 'error', message: 'Access Denied.' };
                if (!_syncPhoneOk_(stData[i], deviceId, isHQ)) return { status: 'device_denied', message: SYNC_DENIED_MSG };   // __59_ (S3-3)
                found = true;
                groups = (stData[i][3] || '').toString().toLowerCase();
                staffRow = stData[i]; staffName = String(stData[i][0]);   // __62_
                break;
            }
        }
        if (!found) return { status: 'error', message: 'Access Denied.' };
        const ids = [];
        const nSheet = ss.getSheetByName('Notices');
        if (nSheet) {
            const nData = nSheet.getDataRange().getValues();
            for (let i = nData.length - 1; i > 0 && ids.length < NOTICE_CHECK_MAX; i--) {
                if (nData[i][6] === 'Active' && _targetMatch_(nData[i][7], name, groups)) ids.push(nData[i][1]);
            }
        }
        const heard = _noticeHeard_(staffName, staffRow, deviceId, isHQ);   // __62_ (F126-1): never throws, never changes the answer
        return { status: 'success', ids: ids, build: TEMPLATE_BUILD, heard: heard };
    } catch (err) {
        return { status: 'error', message: String(err) };
    }
}

// ==========================================
// __58_ (session 112): THE ALARM GATE (S3-2) AND INPUT CHECKS (S3-1, S3-5)
// ==========================================
// Why: the worker key is public (it sits in config.json next to the worker app), so before __58_ anyone could post as any
// worker. Proven in session 111/112: a forged post from a stranger's phone could close a real PANIC or DURESS (Resolve,
// notifySafety, Departed, PIN clear, Extended, Completed, a new visit) or freeze an overdue escalation (a routine post with
// a later due time), and a hostile GPS value or worker name could run code in the Monitor.
// Design: Russell, 3 Nov 2026 (sessions 111 and 112):
//   - HQ Resolve needs the master key.
//   - While a worker's latest visit row is in alarm (col K rank 2 or more), a post for that worker from any phone other
//     than the one in Staff col E may only RAISE an alarm or report its position. Anything else is refused, and any due
//     time it carries is ignored. A worker with no phone in col E is treated as "not this phone" (re-register first).
//   - A refused post is answered "success" with saved:false. The phone's alarm queue sends oldest first and never gives up
//     on an alarm-lane record, so an error reply would block every later PANIC from that phone. The alarm stays up on the
//     server, escalation carries on and HQ rings the worker - the safe direction.
//   - Every refusal writes an Audit row; one email per alarm visit goes to the health-email address (or the script owner).
//   - Outside an alarm nothing changes (Russell: "only while an alarm is up").
//   - The master key (the Monitor) is never gated.

const GATE_REFUSED_NOTICE = 'This phone is not the one registered for this worker, so this was not saved. ' +
                            'Ask your administrator to re-register this phone, or phone HQ.';
const GATE_MAIL_TTL_S = 21600;   // one admin email per alarm visit row, at most once every 6 hours (CacheService maximum)
const GATE_CLEAR_WORDS = ['USER_SAFE', 'EXTENDED', 'DEPARTED', 'COMPLETED'];   // the words handleWorkerPost treats as a clear
const GATE_NEUTRAL_ACTIONS = ['registerDevice', 'acknowledgeNotice', 'broadcast', 'workerTopic', 'workerTopicTest', 'contactsUpdate', 'claimSetup'];   // __61_; __66_ claimSetup
const NAME_MAX_CHARS = 60;

/** __58_ (S3-1): "lat,lng" - two numbers in range, a comma, optional spaces. The same shape Monitor __17_ accepts. */
const _COORD_PAIR_RE_ = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
function _isCoordPair_(v) {
    const m = _COORD_PAIR_RE_.exec(String(v == null ? '' : v));
    if (!m) return false;
    const lat = Number(m[1]), lng = Number(m[2]);
    return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/**
 * __58_ (S3-5): a value for a sheet cell. Text starting with = + - @ (or a tab or a return) would become a live formula, so it
 * gets a leading apostrophe (Sheets keeps it as text and getValue returns it without the apostrophe). GPS pairs and plain
 * numbers are left as they are (neither is a formula, and both are stored that way today). Anything that is not text is unchanged.
 */
function _cell_(v) {
    if (typeof v !== 'string' || v === '') return v;
    if (!/^[=+\-@\t\r]/.test(v)) return v;
    if (_COORD_PAIR_RE_.test(v) || /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v.trim())) return v;
    return "'" + v;
}
function _cellRow_(row) { return (row || []).map(_cell_); }

/** __58_: the last 4 characters of a phone id, for Audit rows and emails (the full id is never written out). */
function _idTail_(id) {
    const s = String(id == null ? '' : id).trim();
    return s ? '...' + s.slice(-4) : '(none)';
}

let _INPUT_NOTES = [];   // __58_ (S3-1): what _cleanInputs_ changed, audited once the script lock is held

/**
 * __58_ (S3-1): run at the top of doPost, before the lock (so the busy path sends clean values too). Changes e.parameter in
 * place. Never throws.
 *   - Last Known GPS: anything but a coordinate pair becomes '0,0' (the phone's own "no fix" value, which never overwrites a
 *     real position). A phone with no fix sometimes posts 'null' - also '0,0', without an Audit note.
 *   - Worker Name: letters, digits, spaces, apostrophes, hyphens and full stops, up to 60 characters, are kept as sent. Any other
 *     name is kept only when it exactly matches a Staff name (column A, typed by the administrator); otherwise the other
 *     characters are removed and it is cut to 60. A post is never refused for its name (a raise must always land).
 */
function _cleanInputs_(p) {
    _INPUT_NOTES = [];
    try {
        if (!p) return;
        if (Object.prototype.hasOwnProperty.call(p, 'Last Known GPS')) {
            const g = String(p['Last Known GPS'] == null ? '' : p['Last Known GPS']);
            if (!_isCoordPair_(g)) {
                const quiet = /^\s*(null|undefined)?\s*$/i.test(g);
                if (!quiet) _INPUT_NOTES.push('GPS "' + g.substring(0, 40).replace(/[^\x20-\x7E]/g, '?') + '" is not two numbers - recorded as 0,0 (no fix)');
                p['Last Known GPS'] = '0,0';
            }
        }
        if (Object.prototype.hasOwnProperty.call(p, 'Worker Name')) {
            // __59_ (S115-F1): one name at the door. Outer spaces go; a name that matches a Staff name ignoring case and outer
            // spaces becomes the Staff spelling, so every later step (gate, finder, alerts) sees the same name.
            const raw = String(p['Worker Name'] == null ? '' : p['Worker Name']).trim();
            const _staffName = _staffNameFor_(raw);
            p['Worker Name'] = _staffName !== null ? _staffName : raw;
            const SAFE = /^[\p{L}\p{M}\p{N} .'’-]*$/u;
            if (_staffName === null && !(SAFE.test(raw) && raw.length <= NAME_MAX_CHARS)) {
                let clean = raw.replace(/[^\p{L}\p{M}\p{N} .'’-]/gu, '').replace(/\s+/g, ' ').trim().substring(0, NAME_MAX_CHARS).trim();
                if (!clean) clean = 'Unknown worker';
                p['Worker Name'] = clean;
                _INPUT_NOTES.push('worker name changed to "' + clean + '" (characters a name does not use, or longer than ' + NAME_MAX_CHARS + ')');
            }
        }
    } catch (e) {
        _INPUT_NOTES.push('input check error: ' + String(e).substring(0, 120));
    }
}

/** __58_: true when a Staff row's column A is exactly this text. Read only; never throws (false on any error). */
function _isStaffNameExact_(name) {
    try {
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (!sh || sh.getLastRow() < 2) return false;
        const col = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
        for (let i = 0; i < col.length; i++) if (String(col[i][0]) === name) return true;
    } catch (e) {}
    return false;
}

/**
 * __59_: now the shared row finder. (__58_: the worker's latest visit row, found the way handleWorkerPost found it - the last 51 rows, exact name, PRE_VISIT and
 * DATA_ENTRY_ONLY records skipped). { row, status, due } or null.
 */
function _gateLatestRow_(workerName) {
    // __59_ (P2-8): the shared row finder (whole sheet, names ignoring case and outer spaces, newest col A time).
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
    const lr = _latestRowFor_(sheet, workerName);
    return lr ? { row: lr.row, status: lr.status, due: lr.due } : null;
}

/** __59_ (S115-D2): the HQ email for a refused post on an open visit (no alarm). e = the HTML escaper. */
function _gateVisitEmailHtml_(e, worker, lr, tried, why, sentId, boundId, dueTxt) {
    return '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
        '<p><b>A post tried to end or change an open visit and was refused. The visit is still open. The contacts will be alerted at the due time' +
        (dueTxt ? ' (' + e(dueTxt) + ')' : '') + ' unless the visit is ended or extended from the registered phone.</b></p>' +
        '<table cellpadding="4" style="border-collapse:collapse">' +
        '<tr><td><b>Worker</b></td><td>' + e(worker) + '</td></tr>' +
        '<tr><td><b>Visit now</b></td><td>' + e(lr ? lr.status : '') + ' (Visits row ' + e(lr ? lr.row : '') + ')</td></tr>' +
        '<tr><td><b>Due</b></td><td>' + e(dueTxt || 'not readable') + '</td></tr>' +
        '<tr><td><b>What was tried</b></td><td>' + e(tried) + '</td></tr>' +
        '<tr><td><b>Why refused</b></td><td>' + e(why) + '</td></tr>' +
        '<tr><td><b>Phone that sent it</b></td><td>' + e(_idTail_(sentId)) + (boundId === null ? '' : ' (registered phone ' + e(_idTail_(boundId)) + ')') + '</td></tr>' +
        '<tr><td><b>Time</b></td><td>' + e(_fmtLocal_(new Date(), 'd MMM yyyy, h:mm:ss a')) + '</td></tr>' +
        '</table>' +
        '<p><b>What to do now</b></p><ol>' +
        '<li>Phone the worker. If they are safe and still have their registered phone, they end or extend the visit from it.</li>' +
        '<li>If the worker is on a new or reinstalled phone: give them a set-up code (OTG Admin &gt; Set up a worker\'s phone with a code). ' +
        'For an app older than __40_, use OTG Admin &gt; Release a worker\'s phone, then they run Setup again. ' +
        'A visit does not come back to the new phone - once you have spoken to the worker, close it from the Monitor. If that cannot happen before the due time, the contacts will be alerted - resolve it from the Monitor.</li>' +
        '<li>If the worker did not send this, someone else has the app key. Treat it as a security incident and tell your IT adviser.</li>' +
        '</ol><p style="color:#666;font-size:12px">You get at most one of these emails per visit every 6 hours. Every refusal is in the Audit tab ' +
        '(source alarm-gate:refused). ' + e(TEMPLATE_BUILD) + '</p></div>';
}

/** __58_: the phone id in Staff col E for this worker (matched as the sync matches: case and end spaces ignored). '' = none / not found. */
function _gateBoundDevice_(workerName) {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
    if (!sh) return { found: false, bound: '' };
    const want = String(workerName == null ? '' : workerName).toLowerCase().trim();
    const data = sh.getDataRange().getValues();
    for (let i = 1; i < data.length; i++) {
        if (String(data[i][0] == null ? '' : data[i][0]).toLowerCase().trim() !== want) continue;
        return { found: true, bound: String(data[i][4] == null ? '' : data[i][4]).trim() };
    }
    return { found: false, bound: '' };
}

/**
 * __58_ (S3-2): the alarm gate. Called first in _doPostRoute_ (script lock held). Returns null to let the post through, or the
 * reply to send instead. Never throws: an internal error lets the post through as before (a raise must never be blocked).
 */
function _alarmGate_(p) {
    try {
        if (_INPUT_NOTES.length) {
            _audit_('input:cleaned', p['Worker Name'], '', '', '', p['Alarm Status'], p.idempotencyKey, _INPUT_NOTES.join(' ; '));
            _INPUT_NOTES = [];
        }
        const act = String(p.action || '');
        const worker = p['Worker Name'];
        const statusIn = String(p['Alarm Status'] || '');
        if (GATE_NEUTRAL_ACTIONS.indexOf(act) > -1) return null;

        // __59_ (S115-D1): what the worker's latest row is BEFORE this post (shared finder). Kept for updateStaffStatus: an empty
        // Staff col E is filled by a post only when no visit or alarm was open.
        const lr = _gateLatestRow_(worker);
        const inAlarm = !!(lr && _alarmRank_(lr.status.toUpperCase()) >= 2);
        const openVisit = !!(lr && !inAlarm && !_rfClosed_(lr.status) && String(lr.due == null ? '' : lr.due).trim() !== '');
        _GATE_CTX = { openBefore: inAlarm || openVisit };

        if (String(p.key) === String(CONFIG.MASTER_KEY)) return null;   // HQ (the Monitor) is never gated

        if (act === 'resolve') {
            _audit_('alarm-gate:refused', worker, lr ? lr.row : '', lr ? lr.status : '', '', statusIn, p.idempotencyKey,
                    'HQ Resolve needs the master key - refused (posted with the worker key from phone ' + _idTail_(p.deviceId) + ')' +
                    (inAlarm ? '' : ' - no alarm on the latest row'));
            if (inAlarm) _gateAdminEmail_(worker, lr, 'HQ Resolve (' + (String(p['Resolve Outcome'] || '').toUpperCase() || 'no outcome') + ')',
                                          'HQ Resolve needs the master key, and this one was sent with the worker app key. The Monitor always sends the master key.',
                                          p.deviceId, null);
            return { status: 'error', message: 'Resolve needs the master key.' };
        }
        if (!inAlarm && !openVisit) return null;   // __59_: no open visit and no alarm - any phone may post (and start a visit)

        const dev = _gateBoundDevice_(worker);
        const sent = String(p.deviceId == null ? '' : p.deviceId).trim();
        if (dev.bound && sent === dev.bound) return null;                  // the registered phone

        const su = statusIn.toUpperCase();
        const clears = act === 'notifySafety' || GATE_CLEAR_WORDS.some(function (w) { return su.includes(w); });
        const isRaise = !clears && _alarmRank_(su) >= 2;
        const isPulse = !clears && su.includes('ALARM_GPS_PULSE');
        const why = !dev.found ? 'this worker is not in the Staff tab'
                  : !dev.bound ? 'no phone is registered for this worker (Staff column E is empty)'
                  : 'this post did not come from the phone registered for this worker';
        if (isRaise || isPulse) {
            const hadDue = !!p['Anticipated Departure Time'];
            delete p['Anticipated Departure Time'];   // an alarm or a position, but never a new due time
            if (isRaise) _audit_('alarm-gate:raise-other-phone', worker, lr.row, lr.status, '', statusIn, p.idempotencyKey,
                                 'accepted (an alarm is always accepted) - ' + why + ' (phone ' + _idTail_(sent) + ', registered ' + _idTail_(dev.bound) + ')' +
                                 (hadDue ? '; its due time was ignored' : ''));
            return null;
        }
        _audit_('alarm-gate:refused', worker, lr.row, lr.status, '', statusIn, p.idempotencyKey,
                'refused during ' + (inAlarm ? 'an alarm' : 'an open visit') + ' - ' + why + ' (phone ' + _idTail_(sent) + ', registered ' + _idTail_(dev.bound) + ', action=' + (act || 'none') +
                '). Replied success so the phone queue moves on; ' + (inAlarm ? 'the alarm stays up.' : 'the visit stays open and is escalated at its due time.'));
        _gateAdminEmail_(worker, lr, act === 'notifySafety' ? 'All Clear (PIN entry)' : (statusIn || 'a post'), why, sent, dev.bound, inAlarm ? '' : 'visit');
        return { status: 'success', saved: false, notice: GATE_REFUSED_NOTICE };
    } catch (e) {
        _audit_('alarm-gate:error', p && p['Worker Name'], '', '', '', p && p['Alarm Status'], p && p.idempotencyKey,
                'gate error - post let through as before: ' + String(e).substring(0, 160));
        return null;
    }
}

/**
 * __58_: one email per alarm visit row (at most once every 6 hours) to the health-email address, or the script owner.
 * Queued to send after the lock is released. The send never throws: a failed send must not turn a refused post into an error
 * reply (the phone would retry it forever and block its own later alarms).
 */
function _gateAdminEmail_(worker, lr, tried, why, sentId, boundId, mode) {
    try {
        const _v = mode === 'visit';   // __59_ (S115-D2): a refused post on an open visit (no alarm) - its own wording and cache key
        const ck = (_v ? GATE_VISIT_MAIL_PREFIX : 'GATEMAIL_') + String(worker || '').substring(0, 80) + '_' + (lr ? lr.row : 'x');
        try {
            const cache = CacheService.getScriptCache();
            if (cache.get(ck)) return;
            cache.put(ck, '1', GATE_MAIL_TTL_S);
        } catch (_) {}
        const e = function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); };
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
        let _dueTxt = '';
        if (_v && lr && lr.due) { const _d = new Date(lr.due); _dueTxt = isNaN(_d.getTime()) ? String(lr.due) : _fmtLocal_(_d, 'd MMM yyyy, h:mm a'); }
        const subject = _v ? 'OTG security - a change to ' + String(worker || 'a worker').substring(0, 60) + "'s visit was refused (" + org + ')'
                           : 'OTG security - a change to ' + String(worker || 'a worker').substring(0, 60) + "'s alarm was refused (" + org + ')';
        const html = _v ? _gateVisitEmailHtml_(e, worker, lr, tried, why, sentId, boundId, _dueTxt) :
            '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
            '<p><b>A post tried to change an active alarm and was refused. The alarm is still active and escalation carries on.</b></p>' +
            '<table cellpadding="4" style="border-collapse:collapse">' +
            '<tr><td><b>Worker</b></td><td>' + e(worker) + '</td></tr>' +
            '<tr><td><b>Alarm now</b></td><td>' + e(lr ? lr.status : '') + ' (Visits row ' + e(lr ? lr.row : '') + ')</td></tr>' +
            '<tr><td><b>What was tried</b></td><td>' + e(tried) + '</td></tr>' +
            '<tr><td><b>Why refused</b></td><td>' + e(why) + '</td></tr>' +
            '<tr><td><b>Phone that sent it</b></td><td>' + e(_idTail_(sentId)) + (boundId === null ? '' : ' (registered phone ' + e(_idTail_(boundId)) + ')') + '</td></tr>' +
            '<tr><td><b>Time</b></td><td>' + e(_fmtLocal_(new Date(), 'd MMM yyyy, h:mm:ss a')) + '</td></tr>' +
            '</table>' +
            '<p><b>What to do now</b></p><ol>' +
            '<li>Phone the worker and follow your alarm procedure - treat the alarm as real.</li>' +
            '<li>If the worker is on a new or reinstalled phone: give them a set-up code (OTG Admin &gt; Set up a worker\'s phone with a code). ' +
            'For an app older than __40_, use OTG Admin &gt; Release a worker\'s phone, then they run Setup again. ' +
            'After that they can clear alarms with their PIN. Until then HQ can resolve the alarm from the Monitor.</li>' +
            '<li>If the worker did not send this, someone else has the app key. Treat it as a security incident and tell your IT adviser.</li>' +
            '</ol><p style="color:#666;font-size:12px">You get at most one of these emails per alarm visit every 6 hours. Every refusal is in the Audit tab ' +
            '(source alarm-gate:refused). ' + e(TEMPLATE_BUILD) + '</p></div>';
        const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
        _sendOrQueue_('alarm-gate-email', function () {
            try { MailApp.sendEmail({ to: to, subject: subject, htmlBody: html }); }
            catch (err) { _audit_('alarm-gate:email-FAILED', worker, lr ? lr.row : '', '', '', '', '', String(err).substring(0, 160)); }
        });
    } catch (err) {
        _audit_('alarm-gate:email-error', worker, '', '', '', '', '', String(err).substring(0, 160));
    }
}

// ==========================================
// __59_ (session 116): ONE ROW FINDER, ONE NAME AT THE DOOR, THE GATE ON OPEN VISITS (S115-D1)
// ==========================================
// Why: session 115 proved the __58_ alarm gate could be walked around. Nine places decided "the worker's latest row" with
// three windows (last 51 rows / whole sheet / 501), three name rules and two "latest" rules. A stranger's PIN clear sent as
// "Rusty " (space) or after 51 newer rows sent the contacts an All Clear during a real PANIC; a pre-visit record hid an open
// visit from the overdue checker; any phone's post rewrote the contacts' push topics (Staff H/I).
// Design (Russell, 5 Nov 2026, S115-D1 to D3): while a worker's latest row is an OPEN visit or an alarm, a post from any phone
// other than the one in Staff col E may only raise an alarm or report its position. Everything else is refused (saved:false).
// With no open visit, any phone may start one.

const RF_CLOSED_WORDS = ['DEPARTED', 'COMPLETED', 'DATA_ENTRY_ONLY', 'USER_SAFE'];
const GATE_VISIT_MAIL_PREFIX = 'GATEVMAIL_';   // one email per refused open-visit row, at most every 6 hours (S115-D2)
const DUE_ERR_TTL_S = 21600;                   // P2-5: one unreadable-due alert per row and value, at most every 6 hours
const SYNC_DENIED_MSG = 'This phone is not the one registered for this worker. Ask your administrator for a set-up code, or to ' +
                        'release the registered phone, then run Setup again on this phone.';   // __67_ (S160B-F2)
let _RF_SNAP = null;        // per execution: Visits cols A-C and K, read once and reused until a writer invalidates it
let _GATE_CTX = null;       // per doPost: what the gate saw BEFORE this post changed anything ({ openBefore })
let _CHECKER_ADMIN = null;  // per checker run: HQ alerts (P2-5) queued while the lock is held, sent after it is released

/** __59_: a worker name as the finder compares it - outer spaces and case ignored. */
function _rfKey_(name) { return String(name == null ? '' : name).trim().toLowerCase(); }

/** __59_: PRE_VISIT and DATA_ENTRY_ONLY rows are records, never "the visit". */
function _rfIsRecord_(status) {
    const s = String(status == null ? '' : status).toUpperCase();
    return s.includes('PRE_VISIT') || s.includes('DATA_ENTRY_ONLY');
}

/** __59_: a closed row (or a record). */
function _rfClosed_(status) {
    const s = String(status == null ? '' : status).toUpperCase();
    return _rfIsRecord_(s) || RF_CLOSED_WORDS.some(function (w) { return s.includes(w); });
}

/** __59_: col A as milliseconds. An unreadable col A counts as the oldest possible. */
function _rfTime_(v) {
    if (v instanceof Date) { const d = v.getTime(); return isNaN(d) ? -Infinity : d; }
    if (v === '' || v === null || v === undefined) return -Infinity;
    const t = new Date(v).getTime();
    return isNaN(t) ? -Infinity : t;
}

/**
 * __59_ (P2-8): THE rule for "the worker's latest row", used everywhere. Over n rows (0..n-1): records skipped; names compared
 * ignoring case and outer spaces; the newest col A time wins; a tie (or two unreadable times) goes to the later row.
 * Returns { key: index } for every worker, or only for onlyKey when given.
 */
function _rfScan_(n, nameAt, timeAt, statusAt, onlyKey) {
    const best = Object.create(null), bestT = Object.create(null);
    for (let i = 0; i < n; i++) {
        const key = _rfKey_(nameAt(i));
        if (!key) continue;
        if (onlyKey !== undefined && key !== onlyKey) continue;
        if (_rfIsRecord_(statusAt(i))) continue;
        const t = _rfTime_(timeAt(i));
        if (!(key in bestT) || t >= bestT[key]) { bestT[key] = t; best[key] = i; }
    }
    return best;
}

/** __59_: for a getDataRange() array (header in row 0): { key: sheet row number } of each worker's latest row. */
function _rfLatestRowsFromData_(data) {
    const out = Object.create(null);
    const n = Math.max(0, (data ? data.length : 0) - 1);
    const m = _rfScan_(n, function (i) { return data[i + 1][2]; }, function (i) { return data[i + 1][0]; }, function (i) { return data[i + 1][10]; });
    for (const k in m) out[k] = m[k] + 2;
    return out;
}

/** __59_: Visits cols A-C and K (only what the finder needs), read once per execution until a write or a new row. */
function _rfSnap_(sheet) {
    const last = sheet.getLastRow();
    if (_RF_SNAP && _RF_SNAP.last === last) return _RF_SNAP;
    const n = Math.max(0, last - 1);
    _RF_SNAP = {
        last: last, n: n,
        ac: n ? sheet.getRange(2, 1, n, 3).getValues() : [],
        k:  n ? sheet.getRange(2, 11, n, 1).getValues() : []
    };
    return _RF_SNAP;
}

/** __59_: called by every doPost writer after its finder call, so the next finder call reads afresh. */
function _rfInvalidate_() { _RF_SNAP = null; }

/**
 * __59_ (P2-8): the worker's latest row. { row, status, due, data } or null. data is the row read afresh, `width` columns
 * (at least 21, through col U). Whole sheet, records skipped, names ignoring case and outer spaces, newest col A time.
 */
function _latestRowFor_(sheet, workerName, width) {
    if (!sheet) return null;
    const key = _rfKey_(workerName);
    if (!key) return null;
    if (sheet.getLastRow() < 2) return null;
    const s = _rfSnap_(sheet);
    const m = _rfScan_(s.n, function (i) { return s.ac[i][2]; }, function (i) { return s.ac[i][0]; }, function (i) { return s.k[i][0]; }, key);
    if (!(key in m)) return null;
    const row = m[key] + 2;
    let w = Math.max(21, width || 21);
    try { w = Math.min(w, sheet.getMaxColumns()); } catch (_) {}
    const data = sheet.getRange(row, 1, 1, w).getValues()[0];
    return { row: row, status: String(data[10] == null ? '' : data[10]), due: data[20], data: data };
}

/** __59_ (S115-F1): the Staff tab's own spelling of this name (case and outer spaces ignored), or null. Never throws. */
function _staffNameFor_(name) {
    try {
        const want = _rfKey_(name);
        if (!want) return null;
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (!sh || sh.getLastRow() < 2) return null;
        const col = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
        for (let i = 0; i < col.length; i++) {
            const c = col[i][0];
            if (c === '' || c === null || c === undefined) continue;
            if (_rfKey_(c) === want) return String(c);
        }
    } catch (e) {}
    return null;
}

/**
 * __59_ (P2-6): is this key already this worker's Visit ID (col AB)? A visit start retried after its key left the 100-key
 * window is then a duplicate. Read only; never throws (false = create the row, as before).
 */
function _visitIdTaken_(sheet, workerName, key) {
    try {
        if (!sheet || !key) return false;
        const last = sheet.getLastRow();
        if (last < 2 || sheet.getMaxColumns() < VISIT_ID_COL) return false;
        const ids = sheet.getRange(2, VISIT_ID_COL, last - 1, 1).getValues();
        const s = _rfSnap_(sheet);
        const want = _rfKey_(workerName);
        for (let i = ids.length - 1; i >= 0; i--) {
            if (String(ids[i][0] == null ? '' : ids[i][0]).trim() !== key) continue;
            if (s.ac[i] && _rfKey_(s.ac[i][2]) === want) return true;
        }
    } catch (e) {}
    return false;
}

/**
 * __59_ (S3-3): may this phone sync / check notices for this worker? Staff row found by the caller. An empty col E is allowed
 * (first-time setup must work); the master key is never refused.
 */
function _syncPhoneOk_(staffRow, deviceId, isHQ) {
    if (isHQ) return true;
    const bound = String(staffRow[4] == null ? '' : staffRow[4]).trim();
    if (!bound) return true;
    return String(deviceId == null ? '' : deviceId).trim() === bound;
}

/**
 * __59_ (P2-5): a worker's latest open visit has a due time the server cannot read, so nothing would alert the contacts if the
 * worker does not check out. Tell HQ at once: the Health email address (or the script owner) and, when the Settings tab has
 * ADMIN_ALERT_TOPIC, a push to the System Administrator. One alert per row and value every 6 hours. Never throws.
 */
function _dueErrorAlert_(worker, rowNum, entry, dueRaw) {
    try {
        const val = String(dueRaw == null ? '' : dueRaw).substring(0, 60);
        const blank = !dueRaw;   // __62_ (F125-8): col U empty, not merely unreadable
        const ck = 'DUEERR_' + rowNum + '_' + val.replace(/[^A-Za-z0-9]/g, '').substring(0, 40);
        try {
            const cache = CacheService.getScriptCache();
            if (cache.get(ck)) return;
            cache.put(ck, '1', DUE_ERR_TTL_S);
        } catch (_) {}
        _audit_('checker:due-unreadable', worker, rowNum, entry ? entry[10] : '', '', '', '',
                (blank ? 'col U is blank on an open visit' : 'col U "' + val + '" is not a date and time') + ' - HQ alerted (email' + (_settings_().adminAlertTopic ? ' and push' : '') + ')');
        const e = function (s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); };
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
        const who = String(worker || 'a worker').substring(0, 60);
        const subject = 'OTG - ' + who + "'s visit is not being watched: " + (blank ? 'no due time' : 'unreadable due time') + " (" + org + ')';
        const html =
            '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
            (blank ? '<p><b>This open visit has no due time (column U is blank), so the contacts will NOT be alerted if the worker does not check out.</b></p>'   // __62_
                   : '<p><b>The server cannot read the due time of an open visit, so the contacts will NOT be alerted if the worker does not check out.</b></p>') +
            '<table cellpadding="4" style="border-collapse:collapse">' +
            '<tr><td><b>Worker</b></td><td>' + e(worker) + '</td></tr>' +
            '<tr><td><b>Visits row</b></td><td>' + e(rowNum) + '</td></tr>' +
            '<tr><td><b>Status</b></td><td>' + e(entry ? entry[10] : '') + '</td></tr>' +
            '<tr><td><b>Column U holds</b></td><td>' + e(blank ? '(blank)' : val) + '</td></tr>' +
            '<tr><td><b>Time</b></td><td>' + e(_fmtLocal_(new Date(), 'd MMM yyyy, h:mm:ss a')) + '</td></tr>' +
            '</table>' +
            '<p><b>What to do now</b></p><ol>' +
            '<li>Phone the worker and check they are safe.</li>' +
            '<li>Ask them to extend or end the visit in the app - an extend writes a new due time and the server watches the visit again.</li>' +
            '<li>Or correct column U of that Visits row to a date and time (for example 2026-11-05T14:30:00+13:00).</li>' +
            '</ol><p style="color:#666;font-size:12px">You get at most one of these per visit row every 6 hours while it stays unreadable. ' +
            'Audit source checker:due-unreadable. ' + e(TEMPLATE_BUILD) + '</p></div>';
        const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
        const topic = _settings_().adminAlertTopic;
        const job = function () {
            try { MailApp.sendEmail({ to: to, subject: subject, htmlBody: html }); }
            catch (err) { _audit_('checker:due-unreadable-email-FAILED', worker, rowNum, '', '', '', '', String(err).substring(0, 160)); }
            if (topic) {
                try {
                    const r = _sendNtfy(topic, 'OTG: visit not watched - ' + who + ' (' + org + ')',   // __62_ (F125-7): which install
                                        who + "'s visit (Visits row " + rowNum + ') has ' + (blank ? 'no due time' : 'an unreadable due time') + ', so contacts will not be alerted if they do not check out. ' +
                                        'Phone the worker; an extend in the app fixes it. Details by email.', 'high', 'warning');
                    if (!r || !r.ok) _audit_('checker:due-unreadable-push-FAILED', worker, rowNum, '', '', '', '', 'push to the admin topic not accepted' + (r && r.code ? ' (HTTP ' + r.code + ')' : ''));
                } catch (err) { _audit_('checker:due-unreadable-push-FAILED', worker, rowNum, '', '', '', '', String(err).substring(0, 160)); }
            }
        };
        if (_CHECKER_ADMIN) _CHECKER_ADMIN.push(job); else job();
    } catch (err) {
        try { _audit_('checker:due-unreadable-error', worker, rowNum, '', '', '', '', String(err).substring(0, 160)); } catch (_) {}
    }
}

// ==========================================
// __62_ (session 131, 17 Nov 2026, Opus 5.5 high) - BLANK DUE TIME (F125-8), NOTICE CHECK = HEARD (F126-1),
// REAL FIX TIME (F126-4), TIGHTER TRAIL ROUTE (F127-1 fix 3). Design: Russell, HANDOVER_130 section 6a.
// ==========================================

/**
 * __62_ (F125-8): words of a col K status that only a visit or trip row carries - the start (ARRIVED / TRAVELLING), an
 * extend, a PIN clear or HQ "still on site" (back to ARRIVED / TRAVELLING), and every overdue, Critical Timing and welfare
 * step. A row showing one of these must have a due time. Matched by word, like the checker's closed test.
 * Not in the list, on purpose (these rows legitimately have no due time): an alarm raised with no visit running (PANIC,
 * DURESS, SOS - the post itself alerts the contacts at once), a form or note record with no visit (ON SITE,
 * VEHICLE_CHECK_COMPLETED, NOTE_LOGGED, PROCEDURES_UPDATED), LOW BATTERY, GPS pulses. TEST_ALERT never reaches Visits.
 */
const DUE_NEEDED_WORDS = ['ARRIVED', 'TRAVELLING', 'EXTENDED', 'OVERDUE', 'CRITICAL TIMING', '60MIN BREACH', 'WELFARE_MISSED'];
function _dueNeeded_(status) {
    const s = String(status == null ? '' : status).toUpperCase();
    return DUE_NEEDED_WORDS.some(function (w) { return s.indexOf(w) > -1; });
}

// ---------------------------------------------------------------- F126-1: the notice check counts as "heard"

const NOTICE_HEARD_LOCK_MS = 2000;   // the stamp waits at most this long for the script lock, then skips (the next check stamps)
const NOTICE_HEARD_SLOW_MS = 1500;   // a stamp that waited for or held the lock this long gets an Audit row (lock-hold watch item)
const HEARD_CLOSED_WORDS   = ['DEPARTED', 'COMPLETED', 'DATA_ENTRY_ONLY', 'USER_SAFE', 'PRE_VISIT'];

/** __62_ (F126-1): '' when a latest row may be stamped as heard, else why not: 'closed', 'alarm' (rank 2+) or 'not-a-visit'. */
function _heardSkip_(status) {
    const s = String(status == null ? '' : status).toUpperCase();
    if (HEARD_CLOSED_WORDS.some(function (w) { return s.indexOf(w) > -1; })) return 'closed';
    if (_alarmRank_(s) >= 2) return 'alarm';
    if (!_dueNeeded_(s)) return 'not-a-visit';
    return '';
}

/**
 * __62_ (F126-1, Russell S126-D1 option B): the phone's light notice check also means "this phone was heard", so the open
 * visit's Visits col AF is stamped with the server time. Before, a named-site visit posted nothing between start and end, so
 * col AF went quiet after the start and the Monitor showed "No signal" on every normal visit longer than 10 minutes.
 * The phone sends this check only while the app is visible, online, on a visit and NOT in an alarm (worker __29_ onwards),
 * so "heard" keeps its R60 meaning: the app is awake and shows its own warnings.
 * Rules: only the registered phone (Staff col E set and equal to the deviceId sent) - never an empty col E, never the master
 * key; only the worker's latest row, and only while it is an open visit with no alarm (rank below 2), so a stamp can never
 * hide a silent phone during an alarm. The archive deletes Visits rows under the script lock, so the write is made under the
 * same lock (short wait), after the row is read again and found to be the same visit (name and Visit ID, or col A when a
 * legacy row has no Visit ID). Returns a short word for the reply ('stamped', 'hq', 'not-registered', 'no-visit', 'closed',
 * 'alarm', 'not-a-visit', 'busy', 'changed', 'error'). Never throws; a failure leaves col AF as it was (the phone looks
 * silent - the safe side).
 */
function _noticeHeard_(staffName, staffRow, deviceId, isHQ) {
    try {
        if (isHQ) return 'hq';
        const bound = String(staffRow && staffRow[4] != null ? staffRow[4] : '').trim();
        if (!bound || String(deviceId == null ? '' : deviceId).trim() !== bound) return 'not-registered';
        const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        if (!sheet) return 'no-visit';
        _rfInvalidate_();   // a fresh read in this execution
        const lr = _latestRowFor_(sheet, staffName, VISIT_ID_COL);
        if (!lr) return 'no-visit';
        const why = _heardSkip_(lr.status);
        if (why) return why;
        const vid = String(lr.data[VISIT_ID_COL - 1] == null ? '' : lr.data[VISIT_ID_COL - 1]).trim();
        const aWas = String(lr.data[0]);
        const lock = LockService.getScriptLock();
        const t0 = Date.now();
        let got = false;
        try { got = lock.tryLock(NOTICE_HEARD_LOCK_MS); } catch (_) { got = false; }
        const waitMs = Date.now() - t0;
        if (!got) return 'busy';
        let out = 'changed', heldMs = 0;
        const h0 = Date.now();
        try {
            if (lr.row <= sheet.getLastRow()) {
                const w = Math.max(21, Math.min(VISIT_ID_COL, sheet.getMaxColumns()));
                const row = sheet.getRange(lr.row, 1, 1, w).getValues()[0];
                const vidNow = String(row[VISIT_ID_COL - 1] == null ? '' : row[VISIT_ID_COL - 1]).trim();
                const same = _rfKey_(row[2]) === _rfKey_(staffName) && (vid ? vidNow === vid : String(row[0]) === aWas);
                const whyNow = same ? _heardSkip_(row[10]) : '';
                if (same && !whyNow) { _lastHeardSet_(sheet, lr.row, new Date()); out = 'stamped'; }
                else if (whyNow) out = whyNow;
            }
            try { SpreadsheetApp.flush(); } catch (_) {}
        } finally {
            heldMs = Date.now() - h0;
            lock.releaseLock();
        }
        if (waitMs >= NOTICE_HEARD_SLOW_MS || heldMs >= NOTICE_HEARD_SLOW_MS) {
            _audit_('heard:slow', staffName, lr.row, lr.status, '', 'noticeCheck', '', 'lockWait=' + waitMs + 'ms lockHeld=' + heldMs + 'ms result=' + out);
        }
        return out;
    } catch (e) {
        try { _audit_('heard:error', staffName, '', '', '', 'noticeCheck', '', String(e).substring(0, 160) + ' - col AF not stamped (the phone looks silent: the safe side)'); } catch (_) {}
        return 'error';
    }
}

// ---------------------------------------------------------------- F126-4: the phone's real fix time

const FIX_TIME_AHEAD_OK_MS = 120000;     // up to 2 minutes ahead of the server counts as now (phone clocks drift a little)
const FIX_TIME_MAX_AGE_MS  = 86400000;   // older than 24 hours is not a believable fix for an open visit

/** __62_ (F126-4): a coordinate pair that is not the phone's "0,0" no-fix value (the same test as the trail). */
function _isRealFix_(gps) {
    if (!_isCoordPair_(gps)) return false;
    const m = _COORD_PAIR_RE_.exec(String(gps));
    return !(Math.abs(Number(m[1])) <= 0.001 && Math.abs(Number(m[2])) <= 0.001);
}

/**
 * __62_ (F126-4): the phone's fix time as a Date, or null. Accepted: ISO text (what worker __33_ sends), a Date, or
 * milliseconds since 1970 (a number, or 12-13 digits). Not trusted: anything else (the locale text "17/11/2026, 3:16:05 pm"
 * older workers send), a time more than 2 minutes ahead of the server, or one older than 24 hours. 0 to 2 minutes ahead
 * counts as now. why (optional array) gets 'ahead' or 'old'.
 */
function _fixTimeOf_(raw, nowMs, why) {
    let t = NaN;
    if (Object.prototype.toString.call(raw) === '[object Date]') t = raw.getTime();
    else if (typeof raw === 'number') t = raw;
    else {
        const s = String(raw == null ? '' : raw).trim();
        if (/^\d{12,13}$/.test(s)) t = Number(s);
        else { const d = _gpsTime_(s); t = d ? d.getTime() : NaN; }
    }
    if (!isFinite(t)) return null;
    if (t > nowMs + FIX_TIME_AHEAD_OK_MS) { if (why) why.push('ahead'); return null; }
    if (nowMs - t > FIX_TIME_MAX_AGE_MS) { if (why) why.push('old'); return null; }
    return new Date(Math.min(t, nowMs));
}

/**
 * __62_ (F126-4): run in doPost straight after _cleanInputs_, before the lock (the busy path too). Leaves p['GPS Timestamp']
 * as the trusted ISO fix time, or '' when the post has no real fix, no fix time, or one that is not believable - so every
 * reader (col P, the trail, the alert emails) sees one answer. A fix time that parses but is not believable gets an Audit
 * note (input:cleaned); the locale text older workers send is cleared quietly (it was never trusted). Never throws.
 */
function _fixTimeClean_(p) {
    try {
        if (!p || !Object.prototype.hasOwnProperty.call(p, 'GPS Timestamp')) return;
        const raw = p['GPS Timestamp'];
        const why = [];
        const d = _isRealFix_(p['Last Known GPS']) ? _fixTimeOf_(raw, Date.now(), why) : null;
        p['GPS Timestamp'] = d ? d.toISOString() : '';
        if (why.length) {
            _INPUT_NOTES.push('GPS Timestamp "' + String(raw).substring(0, 40).replace(/[^\x20-\x7E]/g, '?') + '" is ' +
                              (why[0] === 'ahead' ? 'more than 2 min ahead of the server' : 'older than 24 h') +
                              ' - not used as the fix time (the old rule applies)');
        }
    } catch (e) {
        try { p['GPS Timestamp'] = ''; } catch (_) {}
        _INPUT_NOTES.push('fix time check error: ' + String(e).substring(0, 120));
    }
}

// ---------------------------------------------------------------- F127-1 fix 3: a tighter ORS trail request

const ORS_TRAIL_SNAP_M     = 100;   // breadcrumbs: the worker keeps only fixes of 50 m or better, so the road is near
const ORS_TRAIL_END_SNAP_M = 350;   // first and last point (start, departure): the ORS default, as before

/** __62_ (F127-1): the ORS body. strict = continue_straight (no U-turn at a breadcrumb) and a snap radius per point. */
function _orsTrailBody_(coords, strict) {
    const b = { coordinates: coords };
    if (strict) {
        b.continue_straight = true;
        b.radiuses = coords.map(function (c, i) { return (i === 0 || i === coords.length - 1) ? ORS_TRAIL_END_SNAP_M : ORS_TRAIL_SNAP_M; });
    }
    return b;
}

/**
 * __62_ (F127-1): one ORS trail request: { km } (text, 2 decimals - the old answer) or { err }. The error is the HTTP code
 * and the ORS error code only: the ORS message names the coordinates, and nothing about where a worker travelled is
 * written down (S114-D1). Never throws.
 */
function _orsTrailFetch_(v, coords, strict) {
    try {
        const response = UrlFetchApp.fetch(
            `https://api.heigit.org/openrouteservice/${v}/directions/driving-car`,
            {
                method: 'post',
                contentType: 'application/json; charset=utf-8',
                headers: { 'Authorization': CONFIG.ORS_API_KEY },
                payload: JSON.stringify(_orsTrailBody_(coords, strict)),
                muteHttpExceptions: true
            }
        );
        const code = response.getResponseCode();
        if (code === 200) {
            const json = JSON.parse(response.getContentText());
            const metres = json.routes[0].summary.distance;
            return { km: (metres / 1000).toFixed(2) };   // as before
        }
        let oc = '';
        try { const j = JSON.parse(response.getContentText()); if (j && j.error && j.error.code !== undefined) oc = ' (ORS code ' + String(j.error.code).replace(/[^0-9A-Za-z]/g, '').substring(0, 8) + ')'; } catch (_) {}
        return { err: 'HTTP ' + code + oc };
    } catch (e) {
        return { err: String(e && e.name || 'error').substring(0, 40) + ' - no answer' };
    }
}

/**
 * __62_ (F127-1 fix 3): the trail distance and how it was got: { km, mode } or null. mode 'strict' = the tighter request
 * answered; 'relaxed' = it failed (often a breadcrumb more than 100 m from any road) and the old request answered - so a
 * strict failure never drops the worker to the straight-line tier. Two requests at most.
 */
function _routeTrail_(trailStr) {
    if (!CONFIG.ORS_API_KEY || CONFIG.ORS_API_KEY.length < 5) return null;
    // Parse "lat,lng|lat,lng|..." into ORS-format [lng, lat] pairs
    const points = String(trailStr == null ? '' : trailStr).split('|').map(seg => {
        const parts = seg.split(',');
        const lat = parseFloat(parts[0]);
        const lng = parseFloat(parts[1]);
        return (!isNaN(lat) && !isNaN(lng)) ? [lng, lat] : null;
    }).filter(Boolean);
    if (points.length < 2) return null;
    const coords = _decimateTrail(points, 40); // ORS free tier supports 50; 40 gives accuracy headroom
    let v = null;
    try { v = getOrsVersion_(CONFIG.ORS_API_KEY); } catch (_) { v = null; }
    if (!v) { _roadFail_('trail', 'no directions API version answered'); return null; }   // __69_ (S176)
    const a = _orsTrailFetch_(v, coords, true);
    if (a.km !== undefined) return { km: a.km, mode: 'strict' };
    const b = _orsTrailFetch_(v, coords, false);
    try {
        _audit_('distance:ors-retry', '', '', '', '', 'getDistanceWithTrail', '',
                'strict trail request failed (' + a.err + ') - retried once with the old settings: ' +
                (b.km !== undefined ? 'answered' : 'failed too (' + b.err + ')') + '; ' + coords.length + ' points');
    } catch (_) {}
    if (b.km !== undefined) return { km: b.km, mode: 'relaxed' };
    console.warn('ORS waypoint routing failed: strict ' + a.err + ', relaxed ' + b.err);
    _roadFail_('trail', 'strict ' + a.err + ', relaxed ' + b.err);   // __69_ (S176, S177-T2)
    return null;
}

// ==========================================
// __60_ (session 118, 5 Nov 2026, Opus 5.5 high) - SAFE EMAIL TEXT (S3-6), 3 WORDS IN THE PUSH (R78), ENGINE WATCHER (F116-5)
// ==========================================

/**
 * __60_ (S3-6): text made safe for an HTML email. Every character that HTML gives a meaning to (& < > " ') becomes plain text,
 * so a worker name, site, note or GPS value typed into (or posted by) a phone can never add links, images or markup to an alert
 * email. Used ONLY where a value goes into HTML; the push, its title, the SMS and the email subject are plain text and keep the
 * value as it is (escaping there would show "&amp;").
 */
function _h_(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
                                     .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * __60_ (S3-8): a JSONP callback name the backend will wrap a reply in. Letters, digits, _ . $ only, up to 64 characters
 * (the Monitor uses _gasLogin_<digits> and _gasCallback_<digits>). Anything else could run script in the caller's page.
 */
function _callbackOk_(cb) { return /^[A-Za-z0-9_.$]{1,64}$/.test(String(cb == null ? '' : cb)); }

/**
 * __60_ (S3-8): an unexpected error in doGet / doPost. The caller gets a plain "Server error"; the detail goes to the Audit tab,
 * at most once per source and message every 10 minutes (the Monitor polls every 10 seconds, so a repeating error must not fill
 * the Audit). Never throws.
 */
function _errAudit_(source, err, worker, status, key) {
    try {
        const msg = String(err == null ? '' : err).substring(0, 200);
        const ck = 'ERRA_' + source + '_' + msg.replace(/[^A-Za-z0-9]/g, '').substring(0, 60);
        try {
            const c = CacheService.getScriptCache();
            if (c.get(ck)) return;
            c.put(ck, '1', 600);
        } catch (_) {}
        _audit_(source, worker || '', '', '', '', status || '', key || '', msg);
    } catch (_) {}
}

// ------------------------------------------------------------------------------------------------------------------------------
// R78 (Russell, 5 Nov 2026): the what3words 3-word location of the LIVE fix goes in the contact push. One message: the backend
// asks the ntfy proxy for the words; the proxy (proxy_ntfy__3_.php) gives up on what3words after 3 seconds, so the alarm push
// waits at most about 3 seconds and then goes, with the words if they came back and without them if not. Google Apps Script
// cannot put a time limit on a web request itself, which is why the limit lives in the proxy. The words for a spot are kept for
// 6 hours, so later alerts at the same place (ladder steps, the email) do not wait or use what3words again.
// No proxy, or the proxy is an older file: no words in the push (never an uncapped wait); the email looks them up as before.
// ------------------------------------------------------------------------------------------------------------------------------
const W3W_CACHE_TTL_S = 6 * 3600;
const W3W_WORDS_RE = /^[^\s.\/\\<>&"'`]{1,40}\.[^\s.\/\\<>&"'`]{1,40}\.[^\s.\/\\<>&"'`]{1,40}$/;

function _w3wKey_() {
    const k = String(CONFIG.W3W_API_KEY || '');
    return (k && !k.includes('%%') && k.length >= 8) ? k : '';
}
function _w3wCacheKey_(lat, lng) { return 'W3W_' + Number(lat).toFixed(5) + ',' + Number(lng).toFixed(5); }
function _w3wCacheGet_(lat, lng) {
    try { const v = CacheService.getScriptCache().get(_w3wCacheKey_(lat, lng)); return (v && W3W_WORDS_RE.test(v)) ? v : null; }
    catch (_) { return null; }
}
function _w3wCachePut_(lat, lng, words) {
    try { if (W3W_WORDS_RE.test(words)) CacheService.getScriptCache().put(_w3wCacheKey_(lat, lng), words, W3W_CACHE_TTL_S); } catch (_) {}
}
/** The proxy address, only when it is a .php file with a secret (an older proxy then answers 400 "no topic", never a push). */
function _w3wProxy_() {
    const url = (CONFIG.NTFY_PROXY_URL && !String(CONFIG.NTFY_PROXY_URL).includes('%%')) ? String(CONFIG.NTFY_PROXY_URL).replace(/\/$/, '') : '';
    const secret = (CONFIG.NTFY_PROXY_SECRET && !String(CONFIG.NTFY_PROXY_SECRET).includes('%%')) ? String(CONFIG.NTFY_PROXY_SECRET) : '';
    return (url && secret && /\.php$/i.test(url.split('?')[0])) ? { url: url, secret: secret } : null;
}
/** At most one Audit row per reason every 6 hours (alerts are rare, but a broken proxy must not fill the Audit). */
function _w3wNote_(worker, how, ms, code, detail) {
    try {
        const ck = 'W3W_NOTE_' + how;
        try { const c = CacheService.getScriptCache(); if (c.get(ck)) return; c.put(ck, '1', W3W_CACHE_TTL_S); } catch (_) {}
        _audit_('w3w:push-without-words', worker || '', '', '', '', '', '',
                how + ' after ' + ms + ' ms' + (code ? ' (HTTP ' + code + ')' : '') + (detail ? ': ' + String(detail).substring(0, 100) : '') +
                (how === 'old-proxy' ? ' - upload proxy_ntfy__3_.php to get the 3 words in the push' : ''));
    } catch (_) {}
}

/**
 * The 3 words for the push. Returns { words: 'filled.count.soap' | null, how, ms }. how: cache, proxy, no-key, no-proxy,
 * old-proxy, timeout, failed. Never throws, and never waits on what3words except through the proxy (capped at 3 s there).
 */
function _w3wForPush_(lat, lng, worker) {
    const t0 = Date.now();
    try {
        if (!_w3wKey_()) return { words: null, how: 'no-key', ms: 0 };
        const c = _w3wCacheGet_(lat, lng);
        if (c) return { words: c, how: 'cache', ms: 0 };
        const px = _w3wProxy_();
        if (!px) return { words: null, how: 'no-proxy', ms: 0 };
        const url = px.url + '?w3w=' + Number(lat).toFixed(6) + ',' + Number(lng).toFixed(6);
        const r = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true, followRedirects: false,
                                           headers: { 'X-Proxy-Secret': px.secret, 'X-W3W-Key': _w3wKey_() } });
        const ms = Date.now() - t0, code = r.getResponseCode();
        let j = null;
        try { j = JSON.parse(r.getContentText()); } catch (_) { j = null; }
        if (code === 200 && j && typeof j.words === 'string' && W3W_WORDS_RE.test(j.words)) {
            _w3wCachePut_(lat, lng, j.words);
            if (ms > 1500) _w3wNote_(worker, 'slow', ms, 0, 'words arrived and were sent');
            return { words: j.words, how: 'proxy', ms: ms };
        }
        const how = (j && j.error === 'timeout') ? 'timeout' : (!j && code === 400) ? 'old-proxy' : 'failed';
        _w3wNote_(worker, how, ms, code, j && j.error);
        return { words: null, how: how, ms: ms };
    } catch (e) {
        const ms = Date.now() - t0;
        _w3wNote_(worker, 'failed', ms, 0, String(e));
        return { words: null, how: 'failed', ms: ms };
    }
}

/**
 * The 3 words for the alert email ('///a.b.c' or null). Reuses the push lookup; otherwise the 6-hour memory, otherwise the
 * direct lookup the email always made (it goes after the push, so it never delays it). Skipped when the proxy just reported
 * that what3words timed out - it is slow, and the emails should not wait for it either.
 */
function _w3wForEmail_(lat, lng, pushRes) {
    try {
        if (pushRes && pushRes.words) return '///' + pushRes.words;
        if (!_w3wKey_()) return null;
        if (pushRes && pushRes.how === 'timeout') return null;
        const c = _w3wCacheGet_(lat, lng);
        if (c) return '///' + c;
        const w = getW3wAddress_(lat, lng);
        const bare = w ? String(w).replace(/^\/\/\//, '') : '';
        if (bare && W3W_WORDS_RE.test(bare)) { _w3wCachePut_(lat, lng, bare); return '///' + bare; }
        return null;
    } catch (_) { return null; }
}

// ------------------------------------------------------------------------------------------------------------------------------
// F116-5 (session 79 decision): tell the System Administrator within about 10 minutes if the 1-minute escalation engine
// (checkOverdueVisits) stops. The engine cannot report its own stop, so a separate watcher runs every 5 minutes on its own
// trigger. The engine installs that trigger by itself (checked at most once an hour, after its alerts have gone) - no setup
// step. Alerts: the Health email address (or the script owner) plus a push to the Settings key ADMIN_ALERT_TOPIC when filled;
// at most one every 6 hours while it stays stopped, and one "running again" message when it recovers.
// What it cannot see: Google stopping EVERY trigger in the project (for example, permission withdrawn) stops the watcher too -
// Healthchecks.io, outside Google, is the cover for that.
// ------------------------------------------------------------------------------------------------------------------------------
const ENGINE_WATCH_FN       = 'checkEngineWatch';
const ENGINE_WATCH_EVERY_MIN = 5;
const ENGINE_WATCH_REPEAT_H = 6;
const ENGINE_WATCH_ENSURE_MS = 60 * 60 * 1000;

/** The watcher (its own 5-minute trigger). Reads two script properties; writes only when it alerts. Never throws. */
function checkEngineWatch() {
    try {
        _settingsReset_();
        const now = new Date();
        const eng = _engineAge_(now);
        const alertedAt = sp.getProperty('ENGINE_STALE_ALERTED_AT');
        if (eng.level === 'STALE' || eng.level === 'NEVER') {
            const last = alertedAt ? new Date(alertedAt) : null;
            if (!last || isNaN(last.getTime()) || (now - last) >= ENGINE_WATCH_REPEAT_H * 3600000) {
                sp.setProperty('ENGINE_STALE_ALERTED_AT', now.toISOString());
                _engineWatchSend_('stale', eng, now);
            }
        } else if (eng.level === 'OK' && alertedAt) {
            sp.deleteProperty('ENGINE_STALE_ALERTED_AT');
            _engineWatchSend_('recovered', eng, now);
        }
    } catch (err) {
        try { _audit_('watch:error', '', '', '', '', '', '', String(err).substring(0, 160)); } catch (_) {}
    }
    // __70_ (S185R1-F1, S187-D1): tidy the failure records every run - the daily health email trigger is optional, so it cannot be
    // the only deleter. Before the push-failure step, so a full store has room again before that step writes its 30-minute limit.
    try { _svcPrune_(); } catch (_) {}
    _pushFailWatch_();   // __69_ (S177-Q1): its own try inside - an error there never stops the engine check above
}

function _engineWatchSend_(kind, eng, now) {
    const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
    const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
    const topic = _settings_().adminAlertTopic;
    const mins = eng.ageMin === null ? null : Math.floor(eng.ageMin);
    const lastRun = eng.time ? _fmtLocal_(eng.time, 'd MMM yyyy, h:mm a') : 'never recorded';
    let subject, html, pushTitle, pushBody, prio, tags;
    if (kind === 'stale') {
        subject = 'OTG URGENT - overdue alerts have STOPPED: the escalation engine has not run ' +
                  (mins === null ? '(never recorded)' : 'for ' + mins + ' minutes') + ' (' + org + ')';
        html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
            '<p><b>The escalation engine (checkOverdueVisits) has not run ' + (mins === null ? '- no run has ever been recorded' : 'for ' + mins + ' minutes') +
            '. Until it runs again, NO overdue or missed welfare check alerts will reach any contact.</b> Panic and duress alarms ' +
            'sent from a phone still go out at once.</p>' +
            '<p>Last run: ' + _h_(lastRun) + '</p>' +
            '<p><b>What to do now</b></p><ol>' +
            '<li>Anyone on a visit right now: phone them, or watch them on the Monitor, until this is fixed.</li>' +
            '<li>Open the Apps Script editor &gt; <b>Triggers</b> (alarm clock icon). There must be a trigger for <b>checkOverdueVisits</b>, ' +
            'time-driven, every 1 minute. If it is missing, add it.</li>' +
            '<li>Open <b>Executions</b> and look for checkOverdueVisits runs that failed - the error says why.</li>' +
            '<li>Run checkOverdueVisits once by hand from the editor (allow any permission it asks for).</li>' +
            '</ol><p style="color:#666;font-size:12px">You get at most one of these every ' + ENGINE_WATCH_REPEAT_H + ' hours while the engine ' +
            'stays stopped, and one message when it runs again. Sent by the engine watcher (checkEngineWatch, every ' + ENGINE_WATCH_EVERY_MIN +
            ' minutes). ' + _h_(TEMPLATE_BUILD) + '</p></div>';
        pushTitle = 'OTG: overdue alerts STOPPED (' + org + ')';
        pushBody = 'The escalation engine has not run ' + (mins === null ? '(never recorded)' : 'for ' + mins + ' min') +
                   '. Overdue alerts are not reaching contacts. Phone anyone on a visit; check Apps Script Triggers and Executions. Details by email.';
        prio = 'urgent'; tags = 'rotating_light,warning';
    } else {
        subject = 'OTG - the escalation engine is running again (' + org + ')';
        html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111"><p><b>The escalation engine (checkOverdueVisits) is running ' +
               'again.</b> Last run: ' + _h_(lastRun) + '. Overdue alerts are being sent normally.</p>' +
               '<p>Check the Visits sheet for anyone who was due while it was stopped.</p>' +
               '<p style="color:#666;font-size:12px">Sent by the engine watcher. ' + _h_(TEMPLATE_BUILD) + '</p></div>';
        pushTitle = 'OTG: escalation engine running again (' + org + ')';
        pushBody = 'Overdue alerts are being sent normally again. Check for anyone who was due while it was stopped.';
        prio = 'default'; tags = 'white_check_mark';
    }
    _audit_('watch:engine-' + kind, '', '', '', '', '', '',
            'engine last ran ' + lastRun + (mins === null ? '' : ' (' + mins + ' min ago)') + ' - HQ told by email' + (topic ? ' and push' : ''));
    try { MailApp.sendEmail({ to: to, subject: subject, htmlBody: html }); }
    catch (err) { _audit_('watch:email-FAILED', '', '', '', '', '', '', String(err).substring(0, 160)); }
    if (topic) {
        try {
            const r = _sendNtfy(topic, pushTitle, pushBody, prio, tags);
            if (!r || !r.ok) _audit_('watch:push-FAILED', '', '', '', '', '', '', 'push to the admin topic not accepted' + (r && r.code ? ' (HTTP ' + r.code + ')' : ''));
        } catch (err) { _audit_('watch:push-FAILED', '', '', '', '', '', '', String(err).substring(0, 160)); }
    }
}

/**
 * Called by the engine after its alerts have gone (lock released): at most once an hour, make sure the watcher trigger exists,
 * and create it if not. A failure is audited at most once a day. Never throws.
 */
function _engineWatchEnsure_() {
    try {
        const nowMs = Date.now();
        const last = Number(sp.getProperty('ENGINE_WATCH_CHECKED_MS') || 0);
        if (last && nowMs - last < ENGINE_WATCH_ENSURE_MS) return;
        sp.setProperty('ENGINE_WATCH_CHECKED_MS', String(nowMs));
        const has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === ENGINE_WATCH_FN; });
        if (has) return;
        ScriptApp.newTrigger(ENGINE_WATCH_FN).timeBased().everyMinutes(ENGINE_WATCH_EVERY_MIN).create();
        _audit_('watch:installed', '', '', '', '', '', '', 'engine watcher trigger created (' + ENGINE_WATCH_FN + ', every ' + ENGINE_WATCH_EVERY_MIN + ' min)');
    } catch (err) {
        try {
            const lastFail = Number(sp.getProperty('ENGINE_WATCH_FAIL_MS') || 0);
            if (!lastFail || Date.now() - lastFail >= 24 * 3600000) {
                sp.setProperty('ENGINE_WATCH_FAIL_MS', String(Date.now()));
                _audit_('watch:install-FAILED', '', '', '', '', '', '', String(err).substring(0, 160));
            }
        } catch (_) {}
    }
}

// ==========================================
// __61_ (session 120, 6 Nov 2026, Opus 5.5 high) - SCHEMA BUILD, CONTACT TOPICS, SITE LOGOS, TRIP TRAIL, RELEASE A PHONE
// ==========================================

// ---------------------------------------------------------------- S113-3 / S118-D7: contactsUpdate (worker __31_ posts it on Save)

/**
 * __61_ (S113-3): the worker saved new contact ntfy topics in Settings. Writes Staff H (emergency) and I (escalation) at once,
 * so an alarm before the next visit post goes to the new topic. Gate-neutral (no visit row is touched).
 *   - Only the phone registered in Staff column E, or the master key, may change them (same rule as the visit posts, S115-F3).
 *   - A blank topic leaves the stored one unchanged (Russell, 6 Nov - S120-D9): an app fault that sends blanks must never
 *     silently switch off a contact's alerts. A value that is not a topic name (letters, digits, - and _) is also kept out.
 *   - Refusals reply success with saved:false (the phone ignores the reply; the Audit row says why). Never throws.
 */
function handleContactsUpdate(p) {
    try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        const sheet = ss.getSheetByName('Staff');
        if (!sheet) return { status: 'success', saved: false, message: 'Staff sheet missing' };
        const data = sheet.getDataRange().getValues();
        const key = _rfKey_(p['Worker Name']);
        let i = -1;
        for (let r = 1; key && r < data.length; r++) { if (_rfKey_(data[r][0]) === key) { i = r; break; } }
        const incoming = String(p.deviceId == null ? '' : p.deviceId).trim();
        if (i < 0) {
            _audit_('staff:contacts-unknown', p['Worker Name'], '', '', '', 'contactsUpdate', p.idempotencyKey,
                    'contact topics posted for a name not in the Staff tab - nothing changed');
            return { status: 'success', saved: false, message: 'Worker not found' };
        }
        const bound = String(data[i][4] == null ? '' : data[i][4]).trim();
        const master = String(p.key) === String(CONFIG.MASTER_KEY);
        if (!master && !(bound && incoming === bound)) {
            _audit_('staff:contacts-refused', data[i][0], '', '', '', 'contactsUpdate', p.idempotencyKey,
                    'contact topics from phone ' + _idTail_(incoming) + ' (registered ' + (bound ? _idTail_(bound) : 'none') +
                    ') - only the registered phone may change them; Staff H/I not changed');
            return { status: 'success', saved: false, message: 'Not the registered phone' };
        }
        const changed = [], kept = [];
        // __66_ (S158B section C): an admin-set slot belongs to the sheet - everything sent for it is ignored, with a plain success.
        const _adm = _stAdminSet_(data[0], data[i]), _admIgnored = {};
        const adminSet = ['primary', 'escalation'].filter(function (s) { return _adm[s]; });
        [['Emergency Contact Ntfy', 8, 'H', 'primary'], ['Escalation Contact Ntfy', 9, 'I', 'escalation']].forEach(function (f) {
            if (_adm[f[3]]) { if (String(p[f[0]] == null ? '' : p[f[0]]).trim()) _admIgnored[f[3]] = true; return; }
            const v = String(p[f[0]] == null ? '' : p[f[0]]).trim();
            if (!v) { kept.push(f[2] + ' blank sent, kept'); return; }
            if (!_topicOk_(v)) { kept.push(f[2] + ' not a topic name, kept'); return; }
            const old = String(data[i][f[1] - 1] == null ? '' : data[i][f[1] - 1]).trim();
            if (v === old) return;
            if (sheet.getMaxColumns() < f[1]) sheet.insertColumnsAfter(sheet.getMaxColumns(), f[1] - sheet.getMaxColumns());
            sheet.getRange(i + 1, f[1]).setValue(_cell_(v));
            changed.push(f[2]);
        });
        // __66_ (S155B 4c): the phone's backup of its own and its contacts' details, in the Staff columns found by header. Only
        // fields sent non-blank are written (a blank never clears). An old app sends none of them, so nothing here runs.
        const _det = _stDetailsIn_(p);
        if (_det.length) {
            const _cols = _stCols_(sheet, true);   // adds any missing header (we hold the doPost lock)
            _det.forEach(function (d) {
                if (d.slot && _adm[d.slot]) { _admIgnored[d.slot] = true; return; }   // __66_ section C
                const c = _cols[d.h];
                if (!c) { kept.push(d.h + ' column missing, kept'); return; }
                if (_stCell_(data[i], c) === d.v) return;
                sheet.getRange(i + 1, c).setValue(_stValue_(d.h, d.v));
                changed.push(d.h);
            });
        }
        Object.keys(_admIgnored).forEach(function (s) { kept.push((s === 'primary' ? 'Primary' : 'Escalation') + ' is set by the administrator, ignored'); });
        _audit_(changed.length ? 'staff:contacts-updated' : 'staff:contacts-same', data[i][0], '', '', '', 'contactsUpdate', p.idempotencyKey,
                (changed.length ? 'Staff ' + changed.join(' and ') + ' changed' : 'no change') + (kept.length ? ' (' + kept.join('; ') + ')' : '') +
                ' - from ' + (master ? 'the master key' : 'the registered phone ' + _idTail_(incoming)));
        return { status: 'success', saved: true, changed: changed, adminSet: adminSet };   // __66_: adminSet
    } catch (err) {
        try { _audit_('staff:contacts-error', p && p['Worker Name'], '', '', '', 'contactsUpdate', p && p.idempotencyKey, String(err).substring(0, 160)); } catch (_) {}
        return { status: 'success', saved: false, message: 'Server error' };
    }
}

// ---------------------------------------------------------------- Company logos on site tiles (S120-D4, D5): Sites column N

const SITES_LOGO_COL    = 14;           // Sites col N
const SITES_LOGO_HEADER = 'Logo URL';

/**
 * __61_: a Sites column N value as a logo link the worker app may show, or ''.
 * Only https; no spaces, quotes, angle brackets, back-ticks or back-slashes; at most 500 characters. A Google Drive share
 * link (file/d/ID/..., open?id=ID, uc?id=ID) becomes the thumbnail link, which an <img> can show when the file is shared
 * "anyone with the link". The worker app checks https again and falls back to the plain tile when the image does not load.
 */
function _logoUrl_(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s || s.length > 500) return '';
    if (!/^https:\/\/[^\/]/i.test(s)) return '';
    if (/[\s"'<>`\\]/.test(s)) return '';
    const m = /^https:\/\/drive\.google\.com\/(?:file\/d\/([A-Za-z0-9_-]{10,})|(?:open|uc)\?(?:[^#]*&)?id=([A-Za-z0-9_-]{10,}))/i.exec(s);
    if (m) return 'https://drive.google.com/thumbnail?id=' + (m[1] || m[2]) + '&sz=w200';
    return s;
}

// ---------------------------------------------------------------- Trip trail (S114-D1): points kept while the trip is open

const TRAIL_MAX_POINTS = 60;            // about 2 hours of the 2-minute trip pulse
const TRAIL_TTL_S      = 21600;         // CacheService maximum; renewed by every new point
const TRAIL_ALARM_RE   = /PANIC|DURESS|SOS|OVERDUE|ESCALAT|WELFARE_MISSED|EMERGENCY/i;
const TRAIL_CLOSED_RE  = /DEPARTED|COMPLETED|USER_SAFE|DATA_ENTRY_ONLY|PRE_VISIT/i;

/**
 * __61_ (S114-D1, Russell 5 Nov): the backend keeps the open trip's recent positions so the Monitor can draw the trail
 * from the start of the trip - but ONLY in the server's short-term memory (CacheService, keyed by the Visit ID), never in the
 * sheet. Nothing about where a worker travelled is written down; the points go when the trip ends (DEPARTED / COMPLETED)
 * or 6 hours after the last point. Recorded for trips, and for any visit while it is in an alarm state. The Monitor feed
 * carries them only while the trip is overdue or an alarm is up (_trailForFeed_). A display aid only: a cache miss means
 * the Monitor shows the single latest point, as it did before. Never throws.
 */
function _trailKey_(visitId) {
    const v = String(visitId == null ? '' : visitId).replace(/[^A-Za-z0-9_.-]/g, '').substring(0, 200);
    return v ? 'TRAIL_' + v : '';
}

function _trailPost_(visitId, incomingStatus, rowStatus, notes, gps, ts) {
    try {
        const k = _trailKey_(visitId);
        if (!k) return;
        const cache = CacheService.getScriptCache();
        const inc = String(incomingStatus || '');
        if (/DEPARTED|COMPLETED/i.test(inc)) { if (typeof cache.remove === 'function') cache.remove(k); return; }
        const isTrip = /\[START_GPS:/.test(String(notes || '')) || /TRAVELLING/i.test(inc) || /TRAVELLING/i.test(String(rowStatus || ''));
        const isAlarm = TRAIL_ALARM_RE.test(inc) || TRAIL_ALARM_RE.test(String(rowStatus || ''));
        if (!isTrip && !isAlarm) return;
        if (!_isCoordPair_(gps)) return;
        const m = _COORD_PAIR_RE_.exec(String(gps));
        const lat = Math.round(Number(m[1]) * 100000) / 100000, lng = Math.round(Number(m[2]) * 100000) / 100000;
        if (Math.abs(lat) <= 0.001 && Math.abs(lng) <= 0.001) return;   // "0,0" = no fix
        let pts = [];
        try { pts = JSON.parse(cache.get(k) || '[]'); if (!Array.isArray(pts)) pts = []; } catch (_) { pts = []; }
        const last = pts.length ? pts[pts.length - 1] : null;
        if (last && last[0] === lat && last[1] === lng) return;
        pts.push([lat, lng, (ts || new Date()).toISOString()]);
        if (pts.length > TRAIL_MAX_POINTS) pts = pts.slice(pts.length - TRAIL_MAX_POINTS);
        cache.put(k, JSON.stringify(pts), TRAIL_TTL_S);
    } catch (err) {
        try { _audit_('trail:error', '', '', '', '', incomingStatus, '', String(err).substring(0, 160)); } catch (_) {}
    }
}

/** __61_: true when a Monitor feed row may carry its trail - an open row, overdue or in an alarm state (pure, tested). */
function _trailEligible_(obj, nowMs) {
    const vid = String(obj && obj['Visit ID'] || '');
    const st = String(obj && obj['Alarm Status'] || '');
    if (!vid || TRAIL_CLOSED_RE.test(st)) return false;
    let due = NaN;
    const dv = obj['Anticipated Departure Time'];
    if (dv) due = (Object.prototype.toString.call(dv) === '[object Date]') ? dv.getTime() : new Date(String(dv)).getTime();
    const overdue = !isNaN(due) && due < nowMs;
    return overdue || TRAIL_ALARM_RE.test(st);
}

/** __61_: the trail for one Monitor feed row, or null. */
function _trailForFeed_(obj, nowMs) {
    try {
        if (!_trailEligible_(obj, nowMs)) return null;
        const k = _trailKey_(obj['Visit ID']);
        const raw = k ? CacheService.getScriptCache().get(k) : null;
        return _trailParse_(raw);
    } catch (_) { return null; }
}

function _trailParse_(raw) {
    try { if (!raw) return null; const pts = JSON.parse(raw); return Array.isArray(pts) && pts.length ? pts : null; }
    catch (_) { return null; }
}

/** __61_: adds Trail to the eligible feed rows with ONE cache read (the Monitor polls every 10 s over up to 501 rows). */
function _trailAttach_(workers, nowMs) {
    try {
        const want = [];
        (workers || []).forEach(function (o) { if (_trailEligible_(o, nowMs)) { const k = _trailKey_(o['Visit ID']); if (k) want.push([o, k]); } });
        if (!want.length) return;
        const cache = CacheService.getScriptCache();
        const keys = want.map(function (w) { return w[1]; });
        let got = null;
        if (typeof cache.getAll === 'function') got = cache.getAll(keys) || {};
        want.forEach(function (w) {
            const pts = _trailParse_(got ? got[w[1]] : cache.get(w[1]));
            if (pts) w[0]['Trail'] = pts;
        });
    } catch (_) {}
}

// ---------------------------------------------------------------- Release a worker's phone (S117-D3)

/** __61_ (S117-D3): admin menu. One click instead of hand-clearing Staff column E for a worker who changed phones. */
function releaseWorkerPhone() {
    const ui = SpreadsheetApp.getUi();
    const resp = ui.prompt("Release a worker's phone",
        "Type the worker's name as it is in the Staff tab (column A).\n\nTheir registered phone (column E) is cleared, so they can run Setup on their new phone.",
        ui.ButtonSet.OK_CANCEL);
    if (resp.getSelectedButton() !== ui.Button.OK) return;
    const look = _releasePhoneLookup_(resp.getResponseText());
    if (!look.ok) { ui.alert(look.message); return; }
    if (look.openVisit) {
        const c = ui.alert('Open visit',
            look.name + ' has an open visit or alarm (' + look.openStatus + ').\n\nIf you release the phone now, posts from the old phone are still accepted, ' +
            'and the old phone becomes the registered one again if it starts the next visit before the new phone runs Setup.\n\nRelease anyway?',
            ui.ButtonSet.YES_NO);
        if (c !== ui.Button.YES) return;
    }
    ui.alert(_releasePhoneDo_(look.name).message);
}

/** __61_: find the Staff row for a release. Never writes. */
function _releasePhoneLookup_(name) {
    const key = _rfKey_(name);
    if (!key) return { ok: false, message: 'No name typed - nothing changed.' };
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const staff = ss.getSheetByName('Staff');
    if (!staff) return { ok: false, message: 'There is no Staff tab - nothing changed.' };
    const data = staff.getDataRange().getValues();
    let i = -1;
    for (let r = 1; r < data.length; r++) { if (_rfKey_(data[r][0]) === key) { i = r; break; } }
    if (i < 0) return { ok: false, message: 'No worker called "' + String(name).trim() + '" in the Staff tab - nothing changed. Check the spelling in column A.' };
    const staffName = String(data[i][0]);
    const dev = String(data[i][4] == null ? '' : data[i][4]).trim();
    if (!dev) return { ok: false, message: staffName + ' has no registered phone (Staff column E is empty) - nothing to release. They can run Setup now.' };
    let openVisit = false, openStatus = '';
    try {
        const v = ss.getSheetByName('Visits');
        const lr = v ? _latestRowFor_(v, staffName, _readWidth_(v)) : null;
        if (lr && lr.data) { openStatus = String(lr.data[10] || ''); openVisit = !TRAIL_CLOSED_RE.test(openStatus) && openStatus !== ''; }
    } catch (_) {}
    return { ok: true, name: staffName, row: i + 1, deviceTail: _idTail_(dev), openVisit: openVisit, openStatus: openStatus };
}

/** __61_: clear Staff column E for the worker, under the script lock (a post may be reading it). Returns { ok, message }. */
function _releasePhoneDo_(name) {
    const lock = LockService.getScriptLock();
    let got = false;
    try { got = lock.tryLock(20000); } catch (_) { got = false; }
    if (!got) return { ok: false, message: 'The server is busy - nothing changed. Please try again in a minute.' };
    try {
        const look = _releasePhoneLookup_(name);   // read again under the lock
        if (!look.ok) return { ok: false, message: look.message };
        SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff').getRange(look.row, 5).setValue('');
        _stTrustReleased_(look.row);   // __66_ (S158B-Q5): a phone registered by name after this never gets the shared contacts
        _audit_('staff:released', look.name, '', '', '', 'releaseWorkerPhone', '',
                'an administrator released phone ' + look.deviceTail + ' (Staff col E cleared' + (look.openVisit ? ', a visit or alarm was open: ' + look.openStatus : '') + ')');
        return { ok: true, message: 'Done. ' + look.name + "'s phone " + look.deviceTail + ' is released.\n\n' +
            'Next: ' + look.name + ' opens the app on the new phone and runs Setup. Make sure the old phone is not used - ' +
            'if it starts a visit first, it becomes the registered phone again.' };
    } catch (err) {
        return { ok: false, message: 'Something went wrong - nothing may have changed: ' + String(err).substring(0, 120) };
    } finally {
        try { SpreadsheetApp.flush(); } catch (_) {}
        lock.releaseLock();
    }
}

// ---------------------------------------------------------------- initWorkbook, text columns (P2-7), warn-only protection (P2-3)

const AI_SCRIBE_HEADER = 'AI Scribe';   // __69_ (S180-2): Templates column AJ - Yes turns the AI summary on for that form
const SCHEMA_TABS = {
    Visits: ['Timestamp', 'Date', 'Worker Name', 'Worker Phone Number', 'Emergency Contact Name', 'Emergency Contact Number',
             'Emergency Contact Email', 'Escalation Contact Name', 'Escalation Contact Number', 'Escalation Contact Email',
             'Alarm Status', 'Notes', 'Location Name', 'Location Address', 'Last Known GPS', 'GPS Timestamp', 'Battery Level',
             'Photo 1', 'Distance (km)', 'Visit Report Data', 'Anticipated Departure Time', 'Signature', 'Photo 2', 'Photo 3',
             'Photo 4', WARN_HEADER, LADDER_MEM_HEADER, VISIT_ID_HEADER, LOCAL_UPDATE_HEADER, WELFARE_DUE_HEADER,
             WELFARE_MEM_HEADER, LAST_HEARD_HEADER],
    Staff: ['Name', 'Role', 'Status', 'Group Membership', 'DeviceID', 'LastVehCheck', 'WOFExpiry', 'Primary Ntfy',
            'Escalation Ntfy', WORKER_TOPIC_HEADER],
    Sites: ['Assigned To', 'Template Name', 'Company Name', 'Site Name', 'Address', 'Contact Name', 'Contact Phone',
            'Contact Email', 'Site Notes', 'Emergency Procedures', 'Risk Level', 'Pre-Visit Form', 'Site GPS', SITES_LOGO_HEADER],
    Templates: (function () {
        const h = ['Type', 'Template Name', 'Assigned To (Worker Names or ALL)', 'Email Recipient'];
        for (let q = 1; q <= 30; q++) h.push('Question ' + q);
        h.push('Form Timing');
        h.push(AI_SCRIBE_HEADER);   // __69_ (S180-2): AJ
        return h;
    })(),
    Notices: NOTICES_HEADERS,
    Resources: ['Category', 'Title', 'Type', 'URL', 'Assigned To']
};
// initWorkbook: how much it does to a tab that already exists. 'check' = fill blank headers and report ones that differ
// (Visits: the server reads it by position); 'fill' = fill blank headers only; 'create' = only make the tab when missing.
const SCHEMA_MODE = { Visits: 'check', Staff: 'fill', Sites: 'fill', Templates: 'create', Notices: 'create', Resources: 'create' };
const WARN_PROTECT_TABS = ['Visits', 'Forms', 'Audit'];
const WARN_PROTECT_DESC = 'OTG: warns before editing or sorting. Do not sort this tab - use Data > Create a filter view (P2-3).';

/** Header text compared ignoring case, spaces and punctuation. */
function _hdrNorm_(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }

/** __61_: admin menu "Set up or repair workbook". Safe to run any number of times. */
function initWorkbook() {
    const r = _initWorkbook_();
    try { SpreadsheetApp.getUi().alert('Set up or repair workbook', r.summary, SpreadsheetApp.getUi().ButtonSet.OK); } catch (_) {}
    return r;
}

/**
 * __61_: makes the workbook ready - on a new install and on an existing one. It ADDS, never changes or removes:
 *   - a missing tab (Visits, Staff, Sites, Templates, Notices, Resources, Forms, Settings, Audit) with its header row;
 *   - a blank header cell filled in; a header that differs is reported, never renamed (columns are read by position);
 *   - P2-3: a warning-only protection on Visits, Forms and Audit (Sheets asks "are you sure?" before an edit or a sort;
 *     the server's own writes are not affected).
 * Runs under the script lock so a post never sees a half-made header. Returns a summary in plain words.
 */
function _initWorkbook_() {
    const out = { created: [], filled: [], differ: [], protectedTabs: [], problems: [], summary: '' };
    const lock = LockService.getScriptLock();
    let got = false;
    try { got = lock.tryLock(20000); } catch (_) { got = false; }
    if (!got) { out.summary = 'The server is busy - nothing changed. Please try again in a minute.'; return out; }
    try {
        const ss = SpreadsheetApp.getActiveSpreadsheet();
        Object.keys(SCHEMA_TABS).forEach(function (tab) {
            try {
                const hdr = SCHEMA_TABS[tab];
                let sh = ss.getSheetByName(tab);
                if (!sh) {
                    sh = ss.insertSheet(tab);
                    sh.appendRow(hdr.slice());
                    try { sh.setFrozenRows(1); } catch (_) {}
                    out.created.push(tab);
                    return;
                }
                const mode = SCHEMA_MODE[tab] || 'create';
                if (mode === 'create') return;
                if (sh.getMaxColumns() < hdr.length) sh.insertColumnsAfter(sh.getMaxColumns(), hdr.length - sh.getMaxColumns());
                const row = sh.getRange(1, 1, 1, hdr.length).getValues()[0];
                hdr.forEach(function (h, j) {
                    const cur = String(row[j] == null ? '' : row[j]).trim();
                    if (!cur) { sh.getRange(1, j + 1).setValue(h); out.filled.push(tab + ' ' + _colA1_(j + 1) + ' "' + h + '"'); }
                    else if (mode === 'check' && _hdrNorm_(cur) !== _hdrNorm_(h)) out.differ.push(tab + ' ' + _colA1_(j + 1) + ' is "' + cur + '" (expected "' + h + '")');
                });
            } catch (e) { out.problems.push(tab + ': ' + String(e).substring(0, 120)); }
        });
        // __66_ (S158B section B): the twelve onboarding columns, found by header and added after the last used column.
        // __69_ (S180-2): Templates is create-only, so AJ1 "AI Scribe" is added here once. A missing heading keeps the AI off.
        out.templatesAj = '';
        try {
            const _tp = ss.getSheetByName('Templates');
            const _aj = SCHEMA_TABS.Templates.length;   // 36 = AJ
            if (_tp && out.created.indexOf('Templates') < 0) {
                if (_tp.getMaxColumns() < _aj) _tp.insertColumnsAfter(_tp.getMaxColumns(), _aj - _tp.getMaxColumns());
                const _cur = String(_tp.getRange(1, _aj).getValue() == null ? '' : _tp.getRange(1, _aj).getValue()).trim();
                if (!_cur) {
                    _tp.getRange(1, _aj).setValue(AI_SCRIBE_HEADER);
                    out.templatesAj = 'Templates: added column AJ "AI Scribe" (type Yes in a form\'s row to turn the AI summary on for that form; Note to Self never).';
                } else if (_hdrNorm_(_cur) !== _hdrNorm_(AI_SCRIBE_HEADER)) {
                    out.templatesAj = 'Templates: column AJ is headed "' + _cur + '", not "AI Scribe" - nothing changed, and the AI summary stays off for every form until AJ1 says AI Scribe.';
                }
            }
        } catch (e) { out.problems.push('Templates AI Scribe column: ' + String(e).substring(0, 120)); }
        out.staffCols = '';
        try {
            const _st = ss.getSheetByName('Staff');
            if (_st) {
                const _c = _stCols_(_st, true);
                out.staffCols = _c._added.length ? 'Staff: added the set-up columns ' + _c._added.join(', ') + '.'
                                                 : 'Staff: all 12 set-up columns are present (Worker Phone to Trusted Phone).';
            }
        } catch (e) { out.problems.push('Staff set-up columns: ' + String(e).substring(0, 120)); }
        try { _formsSheet_(ss); } catch (e) { out.problems.push('Forms: ' + String(e).substring(0, 120)); }
        try { CacheService.getScriptCache().put('SETTINGS_ENSURED', '0', 1); } catch (_) {}
        try { _settingsEnsure_(); } catch (e) { out.problems.push('Settings: ' + String(e).substring(0, 120)); }
        WARN_PROTECT_TABS.forEach(function (tab) {
            const sh = ss.getSheetByName(tab);
            if (!sh) return;
            try {
                const PT = SpreadsheetApp.ProtectionType;
                const have = (sh.getProtections(PT ? PT.SHEET : 'SHEET') || []).some(function (p) {
                    return String(p.getDescription ? p.getDescription() : '').indexOf('OTG:') === 0;
                });
                if (!have) { sh.protect().setDescription(WARN_PROTECT_DESC).setWarningOnly(true); out.protectedTabs.push(tab); }
            } catch (e) { out.problems.push(tab + ' protection: ' + String(e).substring(0, 120)); }
        });
    } finally {
        try { SpreadsheetApp.flush(); } catch (_) {}
        lock.releaseLock();
    }
    const L = [];
    L.push(out.created.length ? 'Tabs created: ' + out.created.join(', ') + '.' : 'No tabs were missing.');
    if (out.filled.length) L.push('Blank headers filled: ' + out.filled.join('; ') + '.');
    if (out.staffCols) L.push(out.staffCols);
    if (out.templatesAj) L.push(out.templatesAj);   // __69_   // __66_
    if (out.differ.length) L.push('Headers that differ (NOT changed - check the column has not moved): ' + out.differ.join('; ') + '.');
    if (out.protectedTabs.length) L.push('Warn-before-editing added to: ' + out.protectedTabs.join(', ') + '. Never sort these tabs; use Data > Create a filter view.');
    if (out.problems.length) L.push('Problems: ' + out.problems.join('; ') + '.');
    out.summary = L.join('\n\n');
    _audit_('workbook:init', '', '', '', '', '', '', out.summary.replace(/\n+/g, ' ').substring(0, 480));
    return out;
}

/** 1 -> A, 27 -> AA. */
function _colA1_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

// ---------------------------------------------------------------- P2-4: a moved Visits column is reported at once

// Columns the server reads by POSITION on the alarm path. A-U must have these headers (as the Factory makes them).
const VISITS_FIXED_HEADERS = [[1, 'Timestamp'], [3, 'Worker Name'], [11, 'Alarm Status'], [12, 'Notes'], [15, 'Last Known GPS'],
                              [21, 'Anticipated Departure Time']];
// Columns Z-AF: their headers are written by the server when first used. A blank is fine; a header that belongs to ANOTHER
// of the server's columns means the columns have shifted.
const VISITS_SERVER_HEADERS = [[WARN_COL, WARN_HEADER], [LADDER_MEM_COL, LADDER_MEM_HEADER], [VISIT_ID_COL, VISIT_ID_HEADER],
                               [LOCAL_UPDATE_COL, LOCAL_UPDATE_HEADER], [WELFARE_DUE_COL, WELFARE_DUE_HEADER],
                               [WELFARE_MEM_COL, WELFARE_MEM_HEADER], [LAST_HEARD_COL, LAST_HEARD_HEADER]];
const HDR_ALERT_TTL_S = 21600;

/** __61_ (P2-4): the problems with the Visits header row, as plain-words strings (pure, tested). */
function _visitsHeaderProblems_(hdrRow) {
    const row = hdrRow || [];
    const cell = function (c) { return String(row[c - 1] == null ? '' : row[c - 1]).trim(); };
    const out = [];
    VISITS_FIXED_HEADERS.forEach(function (x) {
        if (_hdrNorm_(cell(x[0])) !== _hdrNorm_(x[1])) out.push('column ' + _colA1_(x[0]) + ' should be "' + x[1] + '" but is "' + cell(x[0]) + '"');
    });
    const known = {};
    VISITS_FIXED_HEADERS.concat(VISITS_SERVER_HEADERS).forEach(function (x) { known[_hdrNorm_(x[1])] = x; });
    VISITS_SERVER_HEADERS.forEach(function (x) {
        const v = cell(x[0]);
        if (!v || _hdrNorm_(v) === _hdrNorm_(x[1])) return;
        const other = known[_hdrNorm_(v)];
        if (other) out.push('column ' + _colA1_(x[0]) + ' should be "' + x[1] + '" but holds "' + v + '" (the header of column ' + _colA1_(other[0]) + ')');
    });
    return out;
}

/**
 * __61_ (P2-4): called by the overdue checker with the header row it already read. When a column has moved, the checker
 * would read the due time or status from the wrong column, so HQ is told at once: email to the Health address and a push to
 * ADMIN_ALERT_TOPIC, at most every 6 hours for the same problem, plus an Audit row. It never changes what the checker does
 * and never throws.
 */
function _visitsHeaderCheck_(hdrRow) {
    try {
        const probs = _visitsHeaderProblems_(hdrRow);
        if (!probs.length) return;
        const text = probs.join('; ');
        const cache = CacheService.getScriptCache();
        let h = 0; for (let i = 0; i < text.length; i++) h = ((h * 31) + text.charCodeAt(i)) | 0;
        const ck = 'HDRCHK_' + (h >>> 0).toString(36);
        if (cache.get(ck)) return;
        cache.put(ck, '1', HDR_ALERT_TTL_S);
        const topic = _settings_().adminAlertTopic;
        _audit_('checker:header-mismatch', '', 1, '', '', '', '', text.substring(0, 400) + ' - HQ alerted (email' + (topic ? ' and push' : '') + ')');
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
        const subject = 'OTG - Visits columns have moved: overdue alerts may fail (' + org + ')';
        const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
            '<p><b>The Visits tab header row is not what the server expects.</b> The server reads the status, notes, GPS and due time by column ' +
            'position, so a moved or inserted column can stop overdue alerts for every worker.</p><ul>' +
            probs.map(function (s) { return '<li>' + _h_(s) + '</li>'; }).join('') + '</ul>' +
            '<p><b>What to do now</b></p><ol><li>Undo the change (Edit &gt; Undo, or File &gt; Version history), or move the column back.</li>' +
            '<li>Do not insert, delete, move or sort columns in Visits. Add your own columns to the right of column AF only.</li>' +
            '<li>Run OTG Admin &gt; Set up or repair workbook to see the full header check.</li></ol>' +
            '<p style="color:#666;font-size:12px">At most one of these every 6 hours for the same problem. Audit source checker:header-mismatch. ' +
            _h_(TEMPLATE_BUILD) + '</p></div>';
        const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
        const job = function () {
            try { MailApp.sendEmail({ to: to, subject: subject, htmlBody: html }); }
            catch (err) { _audit_('checker:header-email-FAILED', '', 1, '', '', '', '', String(err).substring(0, 160)); }
            if (topic) {
                try {
                    const r = _sendNtfy(topic, 'OTG: Visits columns have moved (' + org + ')',
                                        'The Visits header row has changed (' + text.substring(0, 200) + '). Overdue alerts may fail. Undo the change. Details by email.', 'high', 'warning');
                    if (!r || !r.ok) _audit_('checker:header-push-FAILED', '', 1, '', '', '', '', 'push to the admin topic not accepted' + (r && r.code ? ' (HTTP ' + r.code + ')' : ''));
                } catch (err) { _audit_('checker:header-push-FAILED', '', 1, '', '', '', '', String(err).substring(0, 160)); }
            }
        };
        if (_CHECKER_ADMIN) _CHECKER_ADMIN.push(job); else job();
    } catch (err) {
        try { _audit_('checker:header-check-error', '', 1, '', '', '', '', String(err).substring(0, 160)); } catch (_) {}
    }
}

// ---------------------------------------------------------------- P2-7: the monthly archive keeps text cells as text

// 0-based columns the server writes as text. Read back by getValues() they are plain strings, and writing a plain string
// lets Sheets turn "0211234567" into 211234567 and "22 Oct 2026, 3:16 pm" into a date. The archive now writes them back the
// way the server writes them in the first place (leading apostrophe, which Sheets hides). A real Date or number cell is left
// as it is. Visits: B Date, D / F / I phone numbers, AB Visit ID, AC Last Update (local). Forms: Visit ID, Idempotency Key,
// Received (local).
const ARCHIVE_TEXT_IDX_VISITS = [1, 3, 5, 8, VISIT_ID_COL - 1, LOCAL_UPDATE_COL - 1];
const ARCHIVE_TEXT_IDX_FORMS  = [4, 16, 18];

/** __61_ (P2-7): a row writer for the archive. Text columns keep text; every other cell is made safe as before (_cell_). */
function _textKeepRow_(idx) {
    return function (row) {
        return (row || []).map(function (v, j) {
            if (idx.indexOf(j) > -1 && typeof v === 'string' && v !== '' && v.charAt(0) !== "'") return "'" + v;
            return _cell_(v);
        });
    };
}

// ==========================================
// __63_ (session 145, 20 Nov 2026, Opus 5.5 High) - NO-VISIT ALARM REPEATS (BE1), POSITION FOLLOW-UP (BE2), NEW VISIT
// BEHIND AN ALARM (BE3), ALARM STATE IN THE SYNC (BE4). Design: Russell, HANDOVER_145 section 5.
// ==========================================

// ---------------------------------------------------------------- BE1: repeats for an alarm raised with no visit running

// Col AA labels for a no-due-time alarm row: "<alarm start ISO>|<step>|<label>|<claim ISO>[|RESEND][|SENT]". Kept apart from
// the Critical Timing and standard labels; every other reader of col AA keys on the row's due time, which these rows do not have.
const IDLE_ALARM_LABELS     = ['ALARM', 'ALARM REPEAT', 'ALARM FINAL NOTICE'];
const IDLE_ALARM_REPEAT_MIN = 5;                  // step 2 ("SECOND ALERT") this many minutes after the alarm's start
const IDLE_ALARM_FINAL_MIN  = 10;                 // step 3 ("FINAL NOTICE"), then nothing more
const IDLE_ALARM_ADOPT_MS   = 15 * 60 * 1000;     // an open alarm row with no repeat memory is adopted only if col A is newer

/** __63_ (BE1): 'DURESS' or 'PANIC' (SOS is worded as PANIC by triggerAlerts) - the word the repeats carry. */
function _idleAlarmKind_(status) {
    return String(status == null ? '' : status).toUpperCase().includes('DURESS') ? 'DURESS' : 'PANIC';
}

/**
 * __63_ (BE1): claim step 1 of the repeats for an alarm post on a row with no due time, keyed to the time the post arrived.
 * Returns the mark { rowNum, worker, claimVal } that _queueImmediateAlert_ marks '|SENT' once the alert has gone, or null.
 * worker = the row's own col C text (the mark-sent check compares it exactly). Never throws (a failed claim: Audit row; the
 * checker adopts the row on its next run while col A is recent).
 */
function _idleAlarmClaimStart_(sheet, rowNum, colC, ts, source) {
    const cv = _ladderMemClaim_(sheet, rowNum, ts, 1, source, colC, IDLE_ALARM_LABELS);
    return cv ? { rowNum: rowNum, worker: colC, claimVal: cv } : null;
}

/**
 * __63_ (BE1): the checker's step for an open alarm row with no due time. Called under the script lock; the alert is pushed
 * onto `sends` (sent after release, marked '|SENT' by _runLadderSends_). One step per run.
 */
function _idleAlarmLadder_(sheet, rowNum, entry, worker, status, now, sends) {
    const memRaw = String(entry[LADDER_MEM_COL - 1] || '').trim();
    const parts = memRaw.split('|');
    const isIdle = IDLE_ALARM_LABELS.indexOf(String(parts[2] || '').trim()) > -1;
    const startMs = isIdle ? new Date(parts[0]).getTime() : NaN;
    const mem = (isIdle && !isNaN(startMs)) ? _ladderMemInfo_(memRaw, parts[0]) : null;
    const nowMs = now.getTime();
    if (!mem || mem.step < 1) {
        // No repeat memory: open before __63_, or step 1's claim failed. Adopt it only while the phone is recent.
        const lastMs = _lastHeardMs_(entry[0]);
        if (lastMs === null || nowMs - lastMs > IDLE_ALARM_ADOPT_MS) return;   // an old open row: left as before
        const nowIso = now.toISOString();
        const val = nowIso + '|1|' + IDLE_ALARM_LABELS[0] + '|' + nowIso + '|ADOPTED|SENT';
        try {
            const hdr = sheet.getRange(1, LADDER_MEM_COL);
            if (!String(hdr.getValue() || '').trim()) hdr.setValue(LADDER_MEM_HEADER);
            sheet.getRange(rowNum, LADDER_MEM_COL).setValue(val);
            _audit_('alarm-repeat:adopt', worker, rowNum, status, '', '', '',
                    'open alarm row with no due time and no repeat memory (col AA "' + memRaw.substring(0, 80) + '") - repeats run from now: ' +
                    'second alert at +' + IDLE_ALARM_REPEAT_MIN + ' min, final notice at +' + IDLE_ALARM_FINAL_MIN + ' min');
        } catch (e) {
            _audit_('alarm-repeat:adopt-FAILED', worker, rowNum, status, '', '', '', String(e).substring(0, 200));
        }
        return;
    }
    const diffMins = (nowMs - startMs) / 60000;
    const sent = Math.min(mem.step, 3);
    let next = 0;
    if (sent === 1 && diffMins >= IDLE_ALARM_REPEAT_MIN) next = 2;
    else if (sent === 2 && diffMins >= IDLE_ALARM_FINAL_MIN) next = 3;
    const kind = _idleAlarmKind_(status);
    if (next) {
        const st = _idleAlarmStatus_(kind, next);
        _audit_('alarm-repeat', worker, rowNum, status, st, '', '',
                'diff=' + diffMins.toFixed(1) + 'm AA="' + memRaw + '" sent=' + sent + ' -> sending step ' + next + ' (col K not written)');
        const claimVal = _ladderMemClaim_(sheet, rowNum, new Date(startMs), next, 'alarm-repeat', worker, IDLE_ALARM_LABELS);
        sends.push({ src: 'alarm-repeat', worker: worker, rowNum: rowNum, step: next, status: st, claimVal: claimVal,
                     job: _idleAlarmJob_(sheet, entry, kind, next, startMs) });
    } else if (_ladderResendDue_(mem, nowMs)) {
        const st = _idleAlarmStatus_(kind, sent);
        _audit_('alarm-repeat:resend', worker, rowNum, status, st, '', '',
                'step ' + sent + ' claimed at ' + new Date(mem.claimMs).toISOString() + ' was never marked sent - re-sending once');
        const claimVal = _ladderMemClaim_(sheet, rowNum, new Date(startMs), sent, 'alarm-repeat', worker, IDLE_ALARM_LABELS, true);
        sends.push({ src: 'alarm-repeat', worker: worker, rowNum: rowNum, step: sent, status: st, resend: true, claimVal: claimVal,
                     job: _idleAlarmJob_(sheet, entry, kind, sent, startMs) });
    }
}

/** __63_ (BE1): the alert status text for a step: 'PANIC', 'PANIC REPEAT', 'PANIC FINAL NOTICE' (DURESS likewise). */
function _idleAlarmStatus_(kind, step) {
    return step >= 3 ? kind + ' FINAL NOTICE' : step === 2 ? kind + ' REPEAT' : kind;
}

/** __63_ (BE1): the alert job for a step, built from the row (col O = the newest position), both contacts. No writes. */
function _idleAlarmJob_(sheet, entry, kind, step, startMs) {
    const job = _escalationPayload_(sheet, entry, _idleAlarmStatus_(kind, step), true);
    job.payload['Alarm Raised At'] = new Date(startMs).toISOString();
    // _escalationPayload_ and triggerAlerts match the Staff name exactly; a row whose col C differs in case ("rusty ") would
    // lose the push topics. Fill them from Staff ignoring case and outer spaces (email and SMS come from the row).
    if (!job.payload['Emergency Contact Ntfy'] || !job.payload['Escalation Contact Ntfy']) {
        const t = _contactTopics_(entry[2]);
        if (!job.payload['Emergency Contact Ntfy']) job.payload['Emergency Contact Ntfy'] = t.emg;
        if (!job.payload['Escalation Contact Ntfy']) job.payload['Escalation Contact Ntfy'] = t.esc;
    }
    return job;
}

// ---------------------------------------------------------------- BE2: the position follow-up (and the BE1 hooks on a post)

const GPS_PENDING_TAG = '[NO GPS IN ALERT';        // Notes: an alarm alert went out with no position
const GPS_SENT_TAG    = '[GPS SENT TO CONTACTS';   // Notes: a position has reached the contacts since (the follow-up, or a later alert)

/** __63_ (BE2): is a follow-up owed? True when the newest pending tag is newer than the newest sent tag. */
function _gpsPending_(notes) {
    const s = String(notes == null ? '' : notes);
    const a = s.lastIndexOf(GPS_PENDING_TAG);
    return a > -1 && a > s.lastIndexOf(GPS_SENT_TAG);
}

/** __63_: add a tag on its own line to a row's Notes (col L), reading the cell as it is now. Returns the new text. */
function _notesAppend_(sheet, rowNum, tag) {
    const cur = String(sheet.getRange(rowNum, 12).getValue() || '');
    const val = (cur + '\n' + tag).trim();
    sheet.getRange(rowNum, 12).setValue(_cell_(val));
    return val;
}

/**
 * __63_ (BE1, BE2): called by handleWorkerPost after it has written an EXISTING row (lock held). Returns the BE1 step 1 mark
 * (or null). Never throws.
 *  - an alarm post (PANIC / DURESS / SOS) on a row with no due time claims step 1 of the repeats (a later alarm post restarts them)
 *  - an alarm post that starts a new alarm with no real position adds the pending tag
 *  - an alarm post with a real position while a follow-up is owed: the alert itself carries it - sent tag, no follow-up
 *  - any other non-clearing post with a real position on an open alarm row while a follow-up is owed: sent tag (claim), then
 *    the follow-up is queued (sent after the lock)
 */
function _alarmPostHooks_(sheet, rowNum, rowData, p, ts, clears, fixAt) {
    let mark = null;
    const worker = String(rowData[2] == null ? '' : rowData[2]);
    try {
        const inc = String(p['Alarm Status'] || '').toUpperCase();
        const isAlarmPost = _alarmRank_(inc) >= 4;   // PANIC / SOS / DURESS: doPost alerts the contacts at once
        const exRank = _alarmRank_(String(rowData[10] || ''));
        const realFix = _isRealFix_(p['Last Known GPS']);
        const tstr = _fmtLocal_(ts, 'h:mm:ss a');
        if (isAlarmPost && !rowData[20] && !p['Anticipated Departure Time']) {
            mark = _idleAlarmClaimStart_(sheet, rowNum, worker, ts, 'handleWorkerPost:alarm-start');
        }
        if (isAlarmPost) {
            if (!realFix && exRank < 4) {
                _notesAppend_(sheet, rowNum, GPS_PENDING_TAG + ' ' + tstr + ']');
                _audit_('alarm-gps:pending', worker, rowNum, rowData[10], '', p['Alarm Status'], p.idempotencyKey,
                        'alarm alert sent with no position - the first real position will be sent to the contacts once');
            } else if (realFix && _gpsPending_(rowData[11])) {
                _notesAppend_(sheet, rowNum, GPS_SENT_TAG + ' ' + tstr + ' - with the ' + _idleAlarmKind_(inc) + ' alert]');
                _audit_('alarm-gps:with-alert', worker, rowNum, rowData[10], '', p['Alarm Status'], p.idempotencyKey,
                        'this alarm alert carries a position - no follow-up needed');
            }
        } else if (!clears && exRank >= 4 && realFix && _gpsPending_(rowData[11])) {
            _notesAppend_(sheet, rowNum, GPS_SENT_TAG + ' ' + tstr + ']');   // claimed before send: never a second follow-up
            _audit_('alarm-gps:follow-up', worker, rowNum, rowData[10], '', p['Alarm Status'], p.idempotencyKey,
                    'first real position after an alarm alert sent without one - follow-up to the contacts (after the lock)');
            const snap = rowData.slice();
            snap[14] = String(p['Last Known GPS']);
            snap[15] = (fixAt || ts).toISOString();
            const kind = _idleAlarmKind_(rowData[10]);
            _sendOrQueue_('alarm-gps-followup', function () { _sendGpsFollowUp_(sheet, snap, kind, rowNum); });
        }
    } catch (e) {
        try { _audit_('alarm-hooks:error', worker, rowNum, '', '', p && p['Alarm Status'], p && p.idempotencyKey, String(e).substring(0, 200)); } catch (_) {}
    }
    return mark;
}

/** __63_ (BE1, BE2): the same for a post that made a NEW row (lock held). Returns the BE1 step 1 mark or null. Never throws. */
function _alarmPostNewRow_(sheet, rowNum, p, ts, workerName) {
    try {
        const inc = String(p['Alarm Status'] || '').toUpperCase();
        if (_alarmRank_(inc) < 4) return null;
        if (!_isRealFix_(p['Last Known GPS'])) {
            _notesAppend_(sheet, rowNum, GPS_PENDING_TAG + ' ' + _fmtLocal_(ts, 'h:mm:ss a') + ']');
            _audit_('alarm-gps:pending', workerName, rowNum, '', '', p['Alarm Status'], p.idempotencyKey,
                    'alarm alert sent with no position - the first real position will be sent to the contacts once');
        }
        if (!p['Anticipated Departure Time']) {
            return _idleAlarmClaimStart_(sheet, rowNum, String(sheet.getRange(rowNum, 3).getValue() || workerName), ts, 'handleWorkerPost:alarm-start');
        }
    } catch (e) {
        try { _audit_('alarm-hooks:error', workerName, rowNum, '', '', p && p['Alarm Status'], p && p.idempotencyKey, String(e).substring(0, 200)); } catch (_) {}
    }
    return null;
}

/** __63_: the contacts' ntfy topics, Staff col H / I (name matched ignoring case and outer spaces). Never throws. */
function _contactTopics_(worker) {
    const out = { emg: '', esc: '' };
    try {
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (!sh) return out;
        const d = sh.getDataRange().getValues();
        const want = _rfKey_(worker);
        for (let j = 1; j < d.length; j++) {
            if (_rfKey_(d[j][0]) === want) {
                out.emg = String(d[j][7] == null ? '' : d[j][7]).trim();
                out.esc = String(d[j][8] == null ? '' : d[j][8]).trim();
                break;
            }
        }
    } catch (_) {}
    return out;
}

/**
 * __63_ (BE2): the follow-up with the position, to both contacts (every PANIC / DURESS / SOS alert goes to both). A push to the
 * contact's topic; an email when the contact has no topic or the push was not accepted. No SMS. Runs after the lock is released.
 * row = the Visits row as it was, with col O / P set to the new position.
 */
function _sendGpsFollowUp_(sheet, row, kind, rowNum) {
    const worker = String(row[2] || 'The worker');
    const first = _firstName_(worker) || 'the worker';   // __73_ (Request B)
    const gps = String(row[14] || '').replace(/\s+/g, '');
    const m = /^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(gps);
    if (!m) { _audit_('alarm-gps:follow-up-skipped', worker, rowNum, '', '', '', '', 'position not a coordinate pair'); return; }
    const lat = Number(m[1]), lng = Number(m[2]);
    const link = 'https://maps.google.com/?q=' + lat + '%2C' + lng;
    const at = _gpsTime_(row[15]);
    const atText = at ? _seenText_(at) : '';
    const phoneDisp = _formatPhoneDisplay(row[3]);
    const tel = _cleanPhone(String(row[3] || '')) || '';
    const isDuress = kind === 'DURESS';
    const w3w = _w3wForPush_(lat, lng, worker);   // through the proxy with its 3 s cap (F118-2), or nothing
    const sentAt = _fmtLocal_(new Date(), 'dd/MM/yyyy, h:mm:ss a');
    const title = '📍 ' + (isDuress ? 'DURESS - ' : '') + 'POSITION NOW AVAILABLE - ' + worker;   // __73_ (S216-D2)
    const intro = worker + "'s " + kind + ' alarm alert went out without a GPS position. ' + (first === 'the worker' ? 'The worker' : first) + "'s phone has now sent one. The alarm is still open.";   // __73_ (Request B)
    const callLine = isDuress ? 'If you call: the call may be overheard. Keep it calm and ordinary, and listen for any code phrase you have agreed with ' + first + '.' : '';
    const msg = [
        isDuress ? _duressLead_(first) : '',   // __73_ (S216-D2, S218-D2)
        callLine,
        intro,
        'GPS' + (atText ? ' (at ' + atText + ')' : '') + ': ' + link,
        (w3w && w3w.words) ? 'what3words: ///' + w3w.words : '',
        'Worker: ' + worker + ' · ' + phoneDisp,
        'Sent: ' + sentAt
    ].filter(Boolean).join('\n');
    const extra = {};
    if (tel && !isDuress) extra.click = 'tel:' + tel;   // as the alarm alerts: no tap-to-call on DURESS
    const acts = [];
    if (tel && !isDuress) acts.push('view, ' + _ntfyLabel_('📞 Call worker', 'Call worker') + ', tel:' + tel);   // __73_ (S215-D1)
    acts.push('view, ' + _ntfyLabel_('📍 Map', 'Map') + ', ' + link);
    extra.actions = acts.join('; ');
    const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
        (isDuress ? '<p><b>' + _h_(_duressLead_(first)) + '</b></p>' : '') +   // __73_ (S216-D2)
        (callLine ? '<p><b>' + _h_(callLine) + '</b></p>' : '') +
        '<p><b>' + _h_(intro) + '</b></p>' +
        '<p>GPS' + (atText ? ' (at ' + _h_(atText) + ')' : '') + ': <a href="' + link + '">' + lat + ', ' + lng + '</a></p>' +
        ((w3w && w3w.words) ? '<p>what3words: ///' + _h_(w3w.words) + '</p>' : '') +
        '<p>Worker: ' + _h_(worker) + ' - ' + _h_(phoneDisp) + '</p>' +
        '<p style="color:#666;font-size:12px">Sent ' + _h_(sentAt) + '. One message per alarm. ' + _h_(TEMPLATE_BUILD) + '</p></div>';
    const topics = _contactTopics_(worker);
    const contacts = [{ who: 'primary', name: row[4], email: row[6], topic: topics.emg },
                      { who: 'escalation', name: row[7], email: row[9], topic: topics.esc }];
    const done = [];
    const _gfFails = [];   // __69_ (S177-Q1)
    contacts.forEach(function (c) {
        let pushed = false;
        if (c.topic) {
            try { const r = _sendNtfy(c.topic, title, msg, 'urgent', 'round_pushpin,rotating_light', extra); pushed = !!(r && r.ok); c._r = r; }
            catch (_) { pushed = false; }
        }
        let mailed = false;
        const em = String(c.email || '').trim();
        if (!pushed && em.indexOf('@') > 0) {
            try { MailApp.sendEmail({ to: em, subject: title, htmlBody: html }); mailed = true; }
            catch (err) { _audit_('alarm-gps:follow-up-email-FAILED', worker, rowNum, '', '', '', '', c.who + ': ' + String(err).substring(0, 160)); }
        }
        done.push(c.who + '=' + (pushed ? 'push' : mailed ? 'email' : 'none'));
        if (c.topic && !pushed) _gfFails.push({ who: c.who, r: c._r, mailed: mailed });   // __69_ (S177-Q1)
    });
    _audit_('alarm-gps:follow-up-sent', worker, rowNum, '', '', kind, '', done.join(' ') + (w3w && w3w.words ? ' (with what3words)' : ''));
    if (_gfFails.length) _pushFailRecord_('alarmpush', worker, _gfFails, title, null);   // __69_ (S177-Q1): after the last send
}

// ---------------------------------------------------------------- BE3: a new visit behind an open alarm

const NEW_VISIT_TAG = '[NEW VISIT STARTED';

/**
 * __63_ (BE3): a new visit (ARRIVED / TRAVELLING) is about to be appended while the worker's latest row is an open alarm with
 * no due time. Note on that row (once), Audit, HQ email (+ admin push) after the lock. The row is NOT closed. Never throws.
 */
function _newVisitBehindAlarm_(sheet, workerName, p, ts) {
    try {
        const lr = _latestRowFor_(sheet, workerName, _readWidth_(sheet));
        if (!lr) return false;
        const st = String(lr.status || '').toUpperCase();
        if (['DEPARTED', 'COMPLETED', 'DATA_ENTRY_ONLY', 'USER_SAFE', 'PRE_VISIT'].some(function (w) { return st.indexOf(w) > -1; })) return false;
        // __73_ (S218-D1): a visit or trip row counts only while it holds a DURESS (kept open after an Extend or End visit
        // from the phone): its contacts get ALARM NOT CLEARED and HQ the email, as for an open alarm with no visit.
        const _visitRow73 = lr.due !== '' && lr.due !== null && lr.due !== undefined && String(lr.due).trim() !== '';
        if (_visitRow73 && _alarmRank_(st) !== 5) return false;
        if (_alarmRank_(st) < 4) return false;
        const notes = String(lr.data[11] || '');
        if (notes.indexOf(NEW_VISIT_TAG) > -1) return false;
        const tstr = _fmtLocal_(ts, 'h:mm:ss a');
        _notesAppend_(sheet, lr.row, NEW_VISIT_TAG + ' ' + tstr + ' - this alarm is still open; contacts and HQ being told - see Audit]');   // __65_ (S148R-F3): an attempt
        _audit_('handleWorkerPost:new-visit-behind-alarm', workerName, lr.row, lr.status, '', String(p['Alarm Status'] || ''), p.idempotencyKey,
                'a new visit started while this alarm row (' + (_visitRow73 ? 'a DURESS kept open on a visit row' : 'no due time') + ') is open - contacts and HQ being messaged (see the alarm-behind-visit rows; a contact not reached is retried once after 3 min); row left open; its automatic repeats stop');
        const parts = String(lr.data[LADDER_MEM_COL - 1] || '').split('|');
        const startIso = (IDLE_ALARM_LABELS.indexOf(String(parts[2] || '').trim()) > -1) ? parts[0] : '';
        const info = { worker: String(workerName || ''), row: lr.row, status: lr.status, start: startIso,
                       site: String(p['Location Name'] || ''), kind: String(p['Alarm Status'] || ''), at: ts,
                       snap: lr.data.slice(0, 16), since: _visitRow73 ? '' : _alarmSince_(lr.data),   // __73_: col A of a visit row is its last post
                       visitRow: _visitRow73 };   // __64_ (BE5): the old row's contacts and start
        info.retryKey = _ancClaim_(lr, info);   // __65_ (S148R-D1): claimed under the lock, before the send; never throws
        _sendOrQueue_('alarm-behind-visit', function () { _sendAlarmBehindVisit_(info); });   // __64_ (BE5): contacts, then HQ
        return true;
    } catch (e) {
        try { _audit_('handleWorkerPost:new-visit-behind-alarm-error', workerName, '', '', '', '', p && p.idempotencyKey, String(e).substring(0, 200)); } catch (_) {}
        return false;
    }
}

/** __63_ (BE3): the HQ email and admin push. After the lock. Never throws. */
function _sendAlarmBehindVisitHq_(info) {
    try {
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
        const who = String(info.worker || 'a worker').substring(0, 60);
        const started = info.start ? _fmtLocal_(new Date(info.start), 'd MMM yyyy, h:mm:ss a') : '';
        const cLine = _alarmBehindVisitContactsLine_(info);   // __64_ (BE5): were the contacts asked to call?
        const subject = 'OTG - ' + who + ' started a new ' + (info.kind === 'TRAVELLING' ? 'trip' : 'visit') + ' while an alarm is still open (' + org + ')';
        const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
            '<p><b>' + _h_(who) + ' has started a new ' + (info.kind === 'TRAVELLING' ? 'trip' : 'visit') + ', but an alarm they raised earlier ' + (info.visitRow ? '(a DURESS during an earlier visit or trip)' : '(with no visit running)') + ' is still open.</b></p>' +
            (cLine ? '<p><b>' + _h_(cLine) + '</b></p>' : '') +
            '<table cellpadding="4" style="border-collapse:collapse">' +
            '<tr><td><b>Worker</b></td><td>' + _h_(info.worker) + '</td></tr>' +
            '<tr><td><b>Open alarm</b></td><td>' + _h_(info.status) + ' (Visits row ' + _h_(info.row) + ')</td></tr>' +
            (started ? '<tr><td><b>Alarm raised</b></td><td>' + _h_(started) + '</td></tr>' : '') +
            '<tr><td><b>New ' + (info.kind === 'TRAVELLING' ? 'trip' : 'visit') + '</b></td><td>' + _h_(info.site || '(no site name)') + ', started ' + _h_(_fmtLocal_(info.at, 'd MMM yyyy, h:mm:ss a')) + '</td></tr>' +
            '</table>' +
            '<p><b>What this means</b></p><ul>' +
            '<li>The alarm was not cleared with the PIN (' + (info.visitRow ? 'the earlier visit or trip was extended or ended from the phone without it'
                                                     : 'most likely the phone lost its saved alarm - for example the app data was reset, or another phone was used') + ').</li>' +
            '<li>The contacts get no more automatic alerts for the old alarm. The new ' + (info.kind === 'TRAVELLING' ? 'trip' : 'visit') + ' is watched as normal.</li>' +
            '<li>The Monitor\'s Resolve button acts on the worker\'s latest row (the new ' + (info.kind === 'TRAVELLING' ? 'trip' : 'visit') + '), so it cannot close the old alarm.</li>' +
            '</ul><p><b>What to do now</b></p><ol>' +
            '<li>Phone ' + _h_(who) + ' and check they are safe.</li>' +
            '<li>If the contacts were alerted, let them know the outcome.</li>' +
            '<li>Close the old alarm by hand: in the Visits tab, row ' + _h_(info.row) + ', set column K to USER_SAFE - HQ RESOLVED.</li>' +
            '</ol><p style="color:#666;font-size:12px">Sent once per alarm row. Audit source handleWorkerPost:new-visit-behind-alarm. ' + _h_(TEMPLATE_BUILD) + '</p></div>';
        const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
        try { MailApp.sendEmail({ to: to, subject: subject, htmlBody: html }); }
        catch (err) { _audit_('hq-alarm-behind-visit:email-FAILED', info.worker, info.row, '', '', '', '', String(err).substring(0, 160)); }
        const topic = _settings_().adminAlertTopic;
        if (topic) {
            try {
                const r = _sendNtfy(topic, 'OTG: new visit while an alarm is open - ' + who + ' (' + org + ')',
                                    who + ' started a new ' + (info.kind === 'TRAVELLING' ? 'trip' : 'visit') + ' while an alarm (Visits row ' + info.row + ') is still open. ' +
                                    'Phone the worker. Close the old alarm by hand in the Visits tab. Details by email.', 'high', 'warning');
                if (!r || !r.ok) _audit_('hq-alarm-behind-visit:push-FAILED', info.worker, info.row, '', '', '', '', 'push to the admin topic not accepted' + (r && r.code ? ' (HTTP ' + r.code + ')' : ''));
            } catch (err) { _audit_('hq-alarm-behind-visit:push-FAILED', info.worker, info.row, '', '', '', '', String(err).substring(0, 160)); }
        }
    } catch (err) {
        try { _audit_('hq-alarm-behind-visit:error', info && info.worker, info && info.row, '', '', '', '', String(err).substring(0, 160)); } catch (_) {}
    }
}

// ---------------------------------------------------------------- BE4: the state of the phone's saved alarm, for the sync

const ALARM_ID_MAX = 120;   // longer ids are refused (not-found); outbox keys are about 60 characters

/**
 * __63_ (BE4): { id, state } for the phone's saved alarm. The row is found by its Visit ID (col AB) and must be this worker's
 * (col C, case and outer spaces ignored). state: 'open' = the row is open and col K is an alarm (rank 2+); 'resolved' = the row
 * is closed, or col K is no longer an alarm; 'not-found' = no such row for this worker; 'error' = the lookup failed. The phone
 * clears its alarm on 'resolved' only. Read only; never throws.
 */
function _alarmStateFor_(workerName, alarmId) {
    const id = String(alarmId == null ? '' : alarmId).trim();
    const out = { id: id.substring(0, ALARM_ID_MAX), state: 'not-found' };
    try {
        if (!id || id.length > ALARM_ID_MAX) return out;
        const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        if (!sheet) return out;
        const last = sheet.getLastRow();
        if (last < 2 || sheet.getMaxColumns() < VISIT_ID_COL) return out;
        const ids = sheet.getRange(2, VISIT_ID_COL, last - 1, 1).getValues();
        const want = _rfKey_(workerName);
        for (let i = ids.length - 1; i >= 0; i--) {
            if (String(ids[i][0] == null ? '' : ids[i][0]).trim() !== id) continue;
            const row = sheet.getRange(i + 2, 1, 1, 11).getValues()[0];
            if (_rfKey_(row[2]) !== want) continue;
            const st = String(row[10] == null ? '' : row[10]).toUpperCase();
            const closed = ['DEPARTED', 'COMPLETED', 'DATA_ENTRY_ONLY', 'USER_SAFE'].some(function (w) { return st.indexOf(w) > -1; });
            out.state = (!closed && _alarmRank_(st) >= 2) ? 'open' : 'resolved';
            return out;
        }
        return out;
    } catch (e) {
        try { _audit_('sync:alarm-state-error', workerName, '', '', '', '', '', String(e).substring(0, 160)); } catch (_) {}
        out.state = 'error';
        return out;
    }
}

// ==========================================
// __64_ (session 147B, 20 Nov 2026, Opus 5.5 High) - CONTACTS TOLD WHEN A NEW VISIT STARTS BEHIND AN OPEN ALARM (BE5), OPEN
// ALARM IN THE SYNC (BE6). Design: Russell, S146-D1 (S146_backend63_review.md Part 4).
// ==========================================

/**
 * __64_ (BE5, BE6): when the alarm on this row started, as ISO. The col AA start of the BE1 repeats (the alarm post's arrival,
 * or the adoption time - review R3); otherwise col A (the last post on the row). '' when neither can be read. Never throws.
 */
function _alarmSince_(data) {
    try {
        const parts = String(data[LADDER_MEM_COL - 1] == null ? '' : data[LADDER_MEM_COL - 1]).split('|');
        if (IDLE_ALARM_LABELS.indexOf(String(parts[2] || '').trim()) > -1) {
            const t = new Date(parts[0]).getTime();
            if (!isNaN(t)) return new Date(t).toISOString();
        }
        const a = _rfTime_(data[0]);
        return isFinite(a) ? new Date(a).toISOString() : '';
    } catch (_) { return ''; }
}

// ---------------------------------------------------------------- BE5: "ALARM NOT CLEARED" to the contacts

/** __64_ (BE5): the queued job (after the lock): the contacts first, then the HQ email with the result. Never throws. */
function _sendAlarmBehindVisit_(info) {
    try { info.contacts = _sendAlarmNotCleared_(info); }
    catch (err) {
        info.contacts = { failed: true };   // __65_ (S148R-F2): the HQ email says the contacts may not have been told
        try { _audit_('alarm-behind-visit:contacts-error', info && info.worker, info && info.row, '', '', '', '', String(err).substring(0, 160)); } catch (_) {}
    }
    _ancAfterSend_(info);   // __65_ (S148R-D1): the contacts reached are no longer owed (short lock); never throws
    _sendAlarmBehindVisitHq_(info);
}

/**
 * __64_ (BE5): one message to both contacts of the old alarm row (every PANIC / DURESS / SOS alert went to both). A push to the
 * contact's topic; an email when the contact has no topic or the push was not accepted. Priority urgent. Never an All Clear.
 * Returns { reached, list: [{ who, name, result }] } (result push / email / none; a contact with no name, email or topic is
 * left out). Audit alarm-behind-visit:contacts.
 */
function _sendAlarmNotCleared_(info) {
    const row = info.snap || [];
    const worker = String(row[2] || info.worker || '').trim() || 'The worker';
    const first = _firstName_(worker) || 'the worker';   // __73_ (Request B)
    const kind = _idleAlarmKind_(info.status);
    const isDuress = kind === 'DURESS';
    const what = info.kind === 'TRAVELLING' ? 'trip' : 'visit';
    const raised = info.since ? _fmtLocal_(new Date(info.since), 'h:mm a, d MMM') : '';
    const startedAt = _fmtLocal_(info.at, 'h:mm a, d MMM');
    const where = [String(info.site || '').trim(), startedAt].filter(Boolean).join(', ');
    const phoneDisp = _formatPhoneDisplay(row[3]);
    const tel = _cleanPhone(String(row[3] || '')) || '';
    const sentAt = _fmtLocal_(new Date(), 'dd/MM/yyyy, h:mm:ss a');
    const title = '⚠️ ' + (isDuress ? 'DURESS - ' : '') + 'ALARM NOT CLEARED - ' + worker;   // __73_ (S216-D2)
    const body = worker + ' raised a ' + kind + ' alarm' + (raised ? ' at ' + raised : '') + '. It has not been cleared with ' + first + "'s PIN, " +
        'but ' + first + "'s phone has now started a new " + what + (where ? ' (' + where + ')' : '') + '. Please call ' + first +
        " now to check on " + first + "'s safety. No more automatic alerts will be sent about this alarm.";   // __73_ (Request B)
    const callLine = isDuress ? 'If you call: the call may be overheard. Keep it calm and ordinary, and listen for any code phrase you have agreed with ' + first + '.' : '';
    const msg = [isDuress ? _duressLead_(first) : '', callLine, body, 'Worker: ' + worker + ' · ' + phoneDisp, 'Sent: ' + sentAt].filter(Boolean).join('\n');
    const extra = {};
    if (tel && !isDuress) extra.click = 'tel:' + tel;   // as the alarm alerts: no whole-message tap-to-call on DURESS
    if (tel && !isDuress) extra.actions = 'view, ' + _ntfyLabel_('📞 Call worker', 'Call worker') + ', tel:' + tel;   // __73_ (S215-D1)
    const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
        (isDuress ? '<p><b>' + _h_(_duressLead_(first)) + '</b></p>' : '') +   // __73_ (S216-D2)
        (callLine ? '<p><b>' + _h_(callLine) + '</b></p>' : '') +
        '<p><b>' + _h_(body) + '</b></p>' +
        '<p>Worker: ' + _h_(worker) + ' - ' + _h_(phoneDisp) + '</p>' +
        '<p style="color:#666;font-size:12px">Sent ' + _h_(sentAt) + '. This is not an All Clear. ' + _h_(TEMPLATE_BUILD) + '</p></div>';   // __66_ (S149B-N7)
    const topics = _contactTopics_(worker);
    const contacts = [{ who: 'primary', name: row[4], email: row[6], topic: topics.emg },
                      { who: 'escalation', name: row[7], email: row[9], topic: topics.esc }];
    const out = { reached: 0, list: [] };
    const done = [];
    const _ancFails = [];   // __69_ (S177-Q1)
    contacts.forEach(function (c) {
        if (info.only && info.only.indexOf(c.who) < 0) return;   // __65_ (S148R-D1): the retry goes to the contacts still owed
        const nm = String(c.name == null ? '' : c.name).trim();
        const em = String(c.email == null ? '' : c.email).trim();
        if (!nm && !em && !c.topic) { done.push(c.who + '=absent'); return; }
        let pushed = false;
        if (c.topic) {
            try { const r = _sendNtfy(c.topic, title, msg, 'urgent', 'warning,rotating_light', extra); pushed = !!(r && r.ok); c._r = r; }
            catch (_) { pushed = false; }
        }
        let mailed = false;
        if (!pushed && em.indexOf('@') > 0) {
            try { MailApp.sendEmail({ to: em, subject: title, htmlBody: html }); mailed = true; }
            catch (err) { _audit_('alarm-behind-visit:contacts-email-FAILED', worker, info.row, '', '', '', '', c.who + ': ' + String(err).substring(0, 160)); }
        }
        const result = pushed ? 'push' : mailed ? 'email' : 'none';
        if (result !== 'none') out.reached++;
        out.list.push({ who: c.who, name: nm, result: result });
        done.push(c.who + '=' + result);
        if (c.topic && !pushed) _ancFails.push({ who: c.who, r: c._r, mailed: mailed });   // __69_ (S177-Q1)
    });
    out.first = first;
    _audit_(info.retry ? 'alarm-behind-visit:contacts-retry' : 'alarm-behind-visit:contacts', worker, info.row, info.status, '', kind, '',   // __65_
            done.join(' ') + ' - "ALARM NOT CLEARED" (not an All Clear)' + (info.retry ? ' - the one retry, about 3 min after the first try' : ''));
    if (_ancFails.length) _pushFailRecord_('alarmpush', worker, _ancFails, title + (info.retry ? ' (retry)' : ''), null);   // __69_ (S177-Q1): after the last send
    return out;
}

/** __64_ (BE5): the line the HQ email gains. '' when the contacts step did not run. */
function _alarmBehindVisitContactsLine_(info) {
    const c = info && info.contacts;
    if (c && c.failed) return 'The system could not confirm that the contacts were messaged - phone them yourself.';   // __65_ (S148R-F2)
    if (!c || !c.list) return '';
    const first = c.first || String(info.worker || 'the worker').split(' ')[0];
    if (!c.list.length) return 'No contacts are recorded on the alarm row, so nobody has been asked to call ' + first + '.';
    const missed = c.list.filter(function (x) { return x.result === 'none'; }).map(function (x) { return x.name || ('the ' + x.who + ' contact'); });
    if (!c.reached) return 'The contacts could NOT be reached by push or email (' + missed.join(', ') + ') - phone them yourself.';
    return 'The contacts have been asked to call ' + first + '.' +
        (missed.length ? ' Not reached by push or email: ' + missed.join(', ') + ' - phone them yourself.' : '');
}

// ---------------------------------------------------------------- BE6: an open no-visit alarm, for the sync

/**
 * __64_ (BE6): { id, kind, since } when the worker's latest row (shared finder, records skipped) is open, has a blank due time
 * (col U) and col K is PANIC / SOS / DURESS; otherwise null. id = col AB (the Visit ID W7 / BE4 look up), kind 'PANIC' or
 * 'DURESS' (SOS reported as PANIC), since = _alarmSince_. A blank Visit ID gives null (the phone could not use it). An alarm
 * during a visit is not reported (the visit's own ladder covers a lost visit, F138 D2). Read only; never throws.
 */
function _openAlarmFor_(workerName) {
    try {
        const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        if (!sheet) return null;
        const lr = _latestRowFor_(sheet, workerName, VISIT_ID_COL);
        if (!lr) return null;
        const st = String(lr.status || '').toUpperCase();
        if (_rfClosed_(st)) return null;
        if (lr.due !== '' && lr.due !== null && lr.due !== undefined && String(lr.due).trim() !== '') return null;
        if (_alarmRank_(st) < 4) return null;
        const id = String(lr.data[VISIT_ID_COL - 1] == null ? '' : lr.data[VISIT_ID_COL - 1]).trim();
        if (!id) return null;
        return { id: id, kind: _idleAlarmKind_(st), since: _alarmSince_(lr.data) };
    } catch (e) {
        try { _audit_('sync:open-alarm-error', workerName, '', '', '', '', '', String(e).substring(0, 160)); } catch (_) {}
        return null;
    }
}

// ==========================================
// __65_ (session 149B, 20 Nov 2026, Opus 5.5 High) - ONE RETRY OF "ALARM NOT CLEARED" FOR A CONTACT NOT REACHED.
// Design: Russell, S148R-D1 (S148R-F1 option (d)). Every read-modify-write of the list runs under the script lock: the doPost
// lock (claim), a short lock (after the send) or the checker's lock (the retry).
// ==========================================

const ANC_PROP        = 'ANC_RETRY_V1';    // Script Property: JSON list of pending retries
const ANC_RETRY_MS    = 3 * 60 * 1000;     // the retry is due this long after the claim (the Critical Timing "re-send once after 3 min")
const ANC_MAX_AGE_MS  = 30 * 60 * 1000;    // an entry older than this is dropped unsent (Audit)
const ANC_MAX_ENTRIES = 8;                 // the list never grows past this (oldest dropped, Audit)
const ANC_MAX_CHARS   = 8000;              // nor past this many characters (one Script Property holds about 9 KB)
let _CHECKER_ANC = null;                   // per checker run: retries queued under the lock, sent after it is released

/** __65_: the list, or null when the property cannot be read. A corrupt value is reset to empty (Audit). Never throws. */
function _ancRead_() {
    let raw;
    try { raw = sp.getProperty(ANC_PROP); }
    catch (e) { try { _audit_('alarm-behind-visit:retry-list-error', '', '', '', '', '', '', 'read failed: ' + String(e).substring(0, 160)); } catch (_) {} return null; }
    if (raw === null || raw === undefined || raw === '') return [];
    let list = null;
    try { list = JSON.parse(raw); } catch (_) { list = null; }
    if (!Array.isArray(list)) {
        try {
            sp.deleteProperty(ANC_PROP);
            _audit_('alarm-behind-visit:retry-list-reset', '', '', '', '', '', '', 'the retry list was unreadable and has been reset - pending retries lost: "' + String(raw).substring(0, 120) + '"');
        } catch (_) {}
        return [];
    }
    const ok = list.filter(function (x) {
        return x && typeof x === 'object' && typeof x.k === 'string' && x.k && Number(x.row) >= 2 && Array.isArray(x.owed) && x.m && typeof x.m === 'object';
    });
    if (ok.length !== list.length) {
        // __66_ (S149R-F2): write the cleaned list back (every caller holds the script lock), so this Audit row is written once,
        // not at every checker run. If the write fails, _ancWrite_ says so (retry-list-error) and the next read tries again.
        let saved = false;
        try { saved = _ancWrite_(ok); } catch (_) { saved = false; }
        try { _audit_('alarm-behind-visit:retry-list-reset', '', '', '', '', '', '', (list.length - ok.length) + ' unreadable entr' + (list.length - ok.length === 1 ? 'y' : 'ies') + ' dropped from the retry list' + (saved ? ' - the cleaned list was saved' : ' - the cleaned list could not be saved')); } catch (_) {}
    }
    return ok;
}

/** __65_: write the list (oldest dropped past the caps, Audit; an empty list removes the property). True when written. Never throws. */
function _ancWrite_(list) {
    try {
        const l = (list || []).slice();
        while (l.length && (l.length > ANC_MAX_ENTRIES || JSON.stringify(l).length > ANC_MAX_CHARS)) {
            const x = l.shift();
            _audit_('alarm-behind-visit:retry-dropped', x.wk, x.row, '', '', '', '', 'the retry list is full - oldest entry dropped unsent (owed: ' + (x.owed || []).join(', ') + ')');
        }
        if (l.length) sp.setProperty(ANC_PROP, JSON.stringify(l));
        else sp.deleteProperty(ANC_PROP);
        return true;
    } catch (e) {
        try { _audit_('alarm-behind-visit:retry-list-error', '', '', '', '', '', '', 'write failed: ' + String(e).substring(0, 160)); } catch (_) {}
        return false;
    }
}

/**
 * __65_: claim the retry, under the doPost lock, BEFORE the first send. owed = the contacts present on the old row (a name, an
 * email or a push topic - the rule the first send uses). Returns the entry key, or '' when nothing is owed or the claim
 * failed (Audit; the first send still goes). Never throws.
 */
function _ancClaim_(lr, info) {
    try {
        const d = lr.data || [];
        const wk = String(d[2] == null ? '' : d[2]).trim();
        const topics = _contactTopics_(wk || info.worker);
        const owed = [];
        [['primary', d[4], d[6], topics.emg], ['escalation', d[7], d[9], topics.esc]].forEach(function (c) {
            if (String(c[1] == null ? '' : c[1]).trim() || String(c[2] == null ? '' : c[2]).trim() || c[3]) owed.push(c[0]);
        });
        if (!owed.length) return '';
        const list = _ancRead_();
        if (list === null) return '';
        const now = new Date();
        const vid = String(d[VISIT_ID_COL - 1] == null ? '' : d[VISIT_ID_COL - 1]).trim().substring(0, ALARM_ID_MAX);
        const key = 'anc|' + lr.row + '|' + now.getTime() + '|' + vid.substring(0, 40);
        const cut = function (v) { return String(v == null ? '' : v).substring(0, 200); };
        list.push({ k: key, row: lr.row, vid: vid, wk: wk.substring(0, 100), owed: owed,
                    t0: now.toISOString(), due: new Date(now.getTime() + ANC_RETRY_MS).toISOString(),
                    m: { worker: cut(info.worker), status: cut(info.status), site: cut(info.site), kind: cut(info.kind),
                         at: (info.at instanceof Date && !isNaN(info.at.getTime())) ? info.at.toISOString() : now.toISOString(),
                         since: cut(info.since), c: [d[2], d[3], d[4], d[6], d[7], d[9]].map(cut) } });
        if (!_ancWrite_(list)) return '';
        _audit_('alarm-behind-visit:retry-claim', wk || info.worker, lr.row, lr.status, '', '', '',
                'one retry owed to ' + owed.join(' and ') + ' at ' + _fmtLocal_(new Date(now.getTime() + ANC_RETRY_MS), 'h:mm:ss a') +
                ', unless the first try reaches them');
        return key;
    } catch (e) {
        try { _audit_('alarm-behind-visit:retry-claim-error', info && info.worker, lr && lr.row, '', '', '', '', String(e).substring(0, 160) + ' - no retry; the first try still goes'); } catch (_) {}
        return '';
    }
}

/**
 * __65_: after the first try. The contacts reached (push or email) are no longer owed; the entry goes when nobody is. Under a
 * short lock. The step threw, nobody was reached, or the lock is not obtained: the entry stays as it is. Never throws.
 */
function _ancAfterSend_(info) {
    try {
        if (!info || !info.retryKey) return;
        const c = info.contacts;
        if (!c || c.failed || !c.list) return;   // the step threw: every owed contact stays owed
        const reached = c.list.filter(function (x) { return x.result === 'push' || x.result === 'email'; }).map(function (x) { return x.who; });
        if (!reached.length) return;             // nobody reached: nothing to change
        _withShortLock_('alarm-behind-visit:retry-mark', function (got) {
            if (!got) return;                    // left as claimed: a duplicate beats a miss
            const list = _ancRead_();
            if (!list) return;
            const i = list.findIndex(function (x) { return x.k === info.retryKey; });
            if (i < 0) return;
            const x = list[i];
            x.owed = x.owed.filter(function (w) { return reached.indexOf(w) < 0; });
            if (!x.owed.length) list.splice(i, 1);
            if (_ancWrite_(list)) {
                _audit_(x.owed.length ? 'alarm-behind-visit:retry-owed' : 'alarm-behind-visit:retry-cleared', x.wk, x.row, '', '', '', '',
                        x.owed.length ? 'the first try did not reach ' + x.owed.join(' and ') + ' - one retry at ' + _fmtLocal_(new Date(x.due), 'h:mm:ss a')
                                      : 'every contact was reached on the first try - no retry');
            }
        });
    } catch (e) {
        try { _audit_('alarm-behind-visit:retry-mark-error', info && info.worker, info && info.row, '', '', '', '', String(e).substring(0, 160)); } catch (_) {}
    }
}

/** __65_: why an entry's row no longer qualifies for the retry ('' = it still does). row = the Visits row as read this run. */
function _ancRowProblem_(row, x) {
    if (!row) return 'row ' + x.row + ' no longer exists';
    const vid = String(row[VISIT_ID_COL - 1] == null ? '' : row[VISIT_ID_COL - 1]).trim();
    if (vid !== String(x.vid == null ? '' : x.vid)) return 'row ' + x.row + ' now holds another Visit ID (the sheet was sorted, archived or edited)';
    if (_rfKey_(row[2]) !== _rfKey_(x.wk)) return 'row ' + x.row + ' now holds another worker';
    const st = String(row[10] == null ? '' : row[10]).toUpperCase();
    if (_rfClosed_(st)) return 'the alarm has been closed (col K "' + st.substring(0, 60) + '")';
    if (_alarmRank_(st) < 4) return 'col K is no longer PANIC / SOS / DURESS ("' + st.substring(0, 60) + '")';
    return '';
}

/**
 * __65_: the checker's step, under its lock. data = the Visits rows this run read. An entry past its due time is removed
 * (once only) and, if its row still qualifies, queued for _ancRunSends_ (after the lock). The removal is written before any
 * send is queued: if the write fails nothing is queued, and the next run tries again. Never throws.
 */
function _ancRetryCheck_(data, now) {
    try {
        if (!Array.isArray(_CHECKER_ANC)) return;   // only inside a checker run
        let raw = null;
        try { raw = sp.getProperty(ANC_PROP); } catch (_) { raw = 'x'; }   // a failed read: let _ancRead_ report it
        if (!raw) return;                             // nothing pending (the usual case: one property read per run)
        const list = _ancRead_();
        if (!list || !list.length) return;
        const nowMs = now.getTime();
        const keep = [], queue = [], notes = [];
        list.forEach(function (x) {
            const t0 = Date.parse(x.t0), due = Date.parse(x.due);
            if (!isFinite(t0) || nowMs - t0 > ANC_MAX_AGE_MS) {
                notes.push(['alarm-behind-visit:retry-expired', x, 'over ' + (ANC_MAX_AGE_MS / 60000) + ' minutes old - dropped unsent (owed: ' + x.owed.join(', ') + ')']);
                return;
            }
            if (isFinite(due) && nowMs < due) { keep.push(x); return; }
            const why = _ancRowProblem_(data[x.row - 1], x);
            if (why) { notes.push(['alarm-behind-visit:retry-dropped', x, why + ' - nothing sent']); return; }
            if (!x.owed.length) return;
            queue.push(x);
        });
        if (keep.length === list.length) return;
        if (!_ancWrite_(keep)) return;                // not removed: nothing sent this run; the next run tries again
        notes.forEach(function (n) { _audit_(n[0], n[1].wk, n[1].row, '', '', '', '', n[2]); });
        queue.forEach(function (x) {
            const c = x.m.c || [];
            const snap = ['', '', c[0], c[1], c[2], '', c[3], c[4], '', c[5]];
            const at = new Date(x.m.at);
            _CHECKER_ANC.push({ worker: x.m.worker || x.wk, row: x.row, status: x.m.status, site: x.m.site, kind: x.m.kind,
                                at: isNaN(at.getTime()) ? now : at, since: x.m.since, snap: snap, only: x.owed.slice(), retry: true, vid: x.vid, wk: x.wk });   // __66_ (S149R-F1): vid, wk for the re-read
            _audit_('alarm-behind-visit:retry-queued', x.wk, x.row, x.m.status, '', '', '', 'the row is still an open alarm - retrying ' + x.owed.join(' and ') + ' after the lock (once)');
        });
    } catch (e) {
        try { _audit_('alarm-behind-visit:retry-check-error', '', '', '', '', '', '', String(e).substring(0, 160) + ' - the escalation run is unaffected'); } catch (_) {}
    }
}

/**
 * __66_ (S149R-F1): read the retry's Visits row again just before its send (read only, no lock: HQ may have closed the row by
 * hand since the checker read the sheet). Returns why not to send, or '' to send. A failed read returns '' - a duplicate
 * beats a miss. Never throws.
 */
function _ancRecheckRow_(info) {
    try {
        if (!info || !info.retry || !(Number(info.row) >= 2)) return '';
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        if (!sh) return '';
        if (Number(info.row) > sh.getLastRow()) return 'row ' + info.row + ' no longer exists';
        const w = Math.min(VISIT_ID_COL, sh.getMaxColumns());
        const row = sh.getRange(Number(info.row), 1, 1, w).getValues()[0];
        return _ancRowProblem_(row, { row: info.row, vid: info.vid, wk: info.wk });
    } catch (_) { return ''; }
}

/** __65_: send the retries queued this run, with the lock released. A contact still not reached: Audit only (HQ was told at the first try). Never throws. */
function _ancRunSends_() {
    const jobs = _CHECKER_ANC || [];
    _CHECKER_ANC = null;
    jobs.forEach(function (info) {
        try {
            const _why = _ancRecheckRow_(info);   // __66_ (S149R-F1)
            if (_why) {
                _audit_('alarm-behind-visit:retry-dropped', info.wk || info.worker, info.row, info.status, '', '', '', _why + ' - nothing sent (checked again just before the send)');
                return;
            }
            const r = _sendAlarmNotCleared_(info);
            const missed = (r.list || []).filter(function (x) { return x.result !== 'push' && x.result !== 'email'; }).map(function (x) { return x.who + '=' + x.result; });
            if (missed.length) _audit_('alarm-behind-visit:contacts-retry-FAILED', info.worker, info.row, info.status, '', '', '',
                                       'the retry did not reach ' + missed.join(' ') + ' - no more tries (HQ was told at the first try)');
        } catch (err) {
            try { _audit_('alarm-behind-visit:contacts-retry-error', info && info.worker, info && info.row, '', '', '', '', String(err).substring(0, 160) + ' - no more tries'); } catch (_) {}
        }
    });
}

// ==========================================
// __66_ SECTION B (session S158B, 24 Nov 2026) - SET UP A WORKER'S PHONE WITH A CODE (onboarding core).
// Design: S155B note sections 4 and 13; S158B design check (Russell: "Agree to all"). The code is never written to the
// Audit, an email or the property - only a salted SHA-256 hash of it.
// ==========================================

const STAFF_NEW_COLS = ['Worker Phone', 'Worker Email', 'Primary Name', 'Primary Phone', 'Primary Email', 'Primary Set By Admin',
                        'Escalation Name', 'Escalation Phone', 'Escalation Email', 'Escalation Set By Admin', 'Contacts Checked',
                        'Trusted Phone'];
const STAFF_DETAIL_COLS = ['Worker Phone', 'Worker Email', 'Primary Name', 'Primary Phone', 'Primary Email',
                           'Escalation Name', 'Escalation Phone', 'Escalation Email'];
const STAFF_PHONE_COLS  = ['Worker Phone', 'Primary Phone', 'Escalation Phone'];   // stored as text (leading 0 kept)
const STAFF_DETAIL_MAX  = 120;                       // characters kept per detail
const SETUP_PROP        = 'OTG_SETUP_CODES_V1';      // Script Property: { s: salt, w: [codes], b: [wrong-try times], bm }
const SETUP_TTL_MS      = 24 * 60 * 60 * 1000;       // a code works for 24 hours
const SETUP_REPLAY_MS   = 30 * 60 * 1000;            // the same phone may ask again with its used code for 30 minutes
const SETUP_MAX_TRIES   = 5;                         // the 5th wrong try locks the code
const SETUP_KEEP_MS     = 24 * 60 * 60 * 1000;       // an expired or locked code is kept this long (so it can say why)
const SETUP_MAX_ENTRIES = 30;                        // the store never grows past this (oldest dropped, Audit)
const SETUP_MAX_CHARS   = 8000;                      // nor past this many characters (one Script Property holds about 9 KB)
const SETUP_BURST_N     = 20;                        // more wrong tries than this in an hour (all workers): one admin email
const SETUP_BURST_MS    = 60 * 60 * 1000;
const CLAIM_MSG = {
    code:    'Code not accepted - check it or ask your administrator.',
    locked:  'This code is locked after 5 wrong tries - ask your administrator for a new one.',
    expired: 'This code has expired - ask your administrator for a new one.',
    busy:    'Server busy - try again in a minute.'
};

/** __66_: the twelve columns' positions (1-based, 0 = missing) from a Staff header row. Header text compared ignoring case and punctuation. */
function _stColsFromHdr_(hdr) {
    const idx = {};
    (hdr || []).forEach(function (h, j) { const k = _hdrNorm_(h); if (k && !(k in idx)) idx[k] = j + 1; });
    const out = {};
    STAFF_NEW_COLS.forEach(function (h) { out[h] = idx[_hdrNorm_(h)] || 0; });
    return out;
}

/**
 * __66_: the twelve columns of the Staff tab. With create (only under the script lock), any missing header is written after
 * the last used column, never before col K (col J is the worker's own topic) and never over a column that holds anything.
 * out._added lists what was added ("Worker Phone (K)").
 */
function _stCols_(sheet, create) {
    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const out = _stColsFromHdr_(sheet.getRange(1, 1, 1, lastCol).getValues()[0]);
    out._added = [];
    if (!create) return out;
    const missing = STAFF_NEW_COLS.filter(function (h) { return !out[h]; });
    if (!missing.length) return out;
    const at = Math.max(lastCol, WORKER_TOPIC_COL);
    if (sheet.getMaxColumns() < at + missing.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), at + missing.length - sheet.getMaxColumns());
    sheet.getRange(1, at + 1, 1, missing.length).setValues([missing]);
    missing.forEach(function (h, j) { out[h] = at + 1 + j; out._added.push(h + ' (' + _colA1_(at + 1 + j) + ')'); });
    _audit_('staff:columns-added', '', '', '', '', '', '', 'Staff columns added after the last used column: ' + out._added.join(', '));
    return out;
}

/** __66_: a mark cell is on: TRUE (a tick box), or the text true, yes, y, x or 1. */
function _stOn_(v) {
    if (v === true) return true;
    const t = String(v == null ? '' : v).trim().toLowerCase();
    return t === 'true' || t === 'yes' || t === 'y' || t === 'x' || t === '1';
}

/** __66_: a cell of a row as trimmed text ('' when the column is missing). */
function _stCell_(row, col) {
    return (col && row && col <= row.length && row[col - 1] != null) ? String(row[col - 1]).trim() : '';
}

/** __66_: which contact slots are admin-set (their "... Set By Admin" mark is on). */
function _stAdminSet_(hdr, row) {
    const c = _stColsFromHdr_(hdr);
    return { primary: !!c['Primary Set By Admin'] && _stOn_(row[c['Primary Set By Admin'] - 1]),
             escalation: !!c['Escalation Set By Admin'] && _stOn_(row[c['Escalation Set By Admin'] - 1]) };
}

/** __66_: the value to write: phone numbers as text (leading 0 kept, _txt_), everything through _cell_ (formula text, S3-5). */
function _stValue_(header, v) {
    return STAFF_PHONE_COLS.indexOf(header) > -1 ? _cell_(_txt_(v)) : _cell_(v);
}

/** __66_: the phone's backup fields in a contactsUpdate post, the ones sent non-blank: [{ h: header, v: value, slot }]. */
function _stDetailsIn_(p) {
    const f = function (a, b) {
        let v = p[a];
        if ((v == null || String(v).trim() === '') && b) v = p[b];
        return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().substring(0, STAFF_DETAIL_MAX);
    };
    return [['Worker Phone', f('Worker Phone Number'), ''], ['Worker Email', f('Worker Email'), ''],
            ['Primary Name', f('Emergency Contact Name'), 'primary'],
            ['Primary Phone', f('Emergency Contact Phone', 'Emergency Contact Number'), 'primary'],
            ['Primary Email', f('Emergency Contact Email'), 'primary'],
            ['Escalation Name', f('Escalation Contact Name'), 'escalation'],
            ['Escalation Phone', f('Escalation Contact Phone', 'Escalation Contact Number'), 'escalation'],
            ['Escalation Email', f('Escalation Contact Email'), 'escalation'],
            ['Contacts Checked', f('Contacts Checked'), '']]
        .filter(function (x) { return x[1] !== ''; })
        .map(function (x) { return { h: x[0], v: x[1], slot: x[2] }; });
}

/** __66_: SHA-256 of salt, worker and code, as hex. */
function _scHash_(salt, key, code) {
    const cs = (Utilities.Charset && Utilities.Charset.UTF_8) ? Utilities.Charset.UTF_8 : undefined;
    const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(salt) + '|' + String(key) + '|' + String(code), cs);
    return b.map(function (x) { const v = x < 0 ? x + 256 : x; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
}

/**
 * __66_: six random digits. Apps Script has no documented cryptographic random source: the digits come from random UUIDs
 * (the version and variant digits skipped), each byte mixed with Math.random, and bytes of 250 and over thrown away so no
 * digit is likelier than another. The real protection is the 5-try lock, the 24 hours and one live code per worker.
 */
function _scNewCode_() {
    let d = '';
    for (let g = 0; d.length < 6 && g < 20; g++) {
        const hex = String(Utilities.getUuid()).replace(/[^0-9a-f]/gi, '');
        for (let j = 0; j + 1 < hex.length && d.length < 6; j += 2) {
            if (j === 12 || j === 16) continue;
            const b = (parseInt(hex.substr(j, 2), 16) ^ Math.floor(Math.random() * 256)) & 255;
            if (b < 250) d += String(b % 10);
        }
    }
    if (d.length < 6) throw new Error('could not make a code');
    return d;
}

/** __66_: the code store, or null when it cannot be read. A corrupt value is reset (Audit). The salt is made at first use. */
function _scRead_() {
    let raw;
    try { raw = sp.getProperty(SETUP_PROP); }
    catch (e) { try { _audit_('staff:code-store-error', '', '', '', '', '', '', 'read failed: ' + String(e).substring(0, 160)); } catch (_) {} return null; }
    let st = null;
    if (raw) {
        try { st = JSON.parse(raw); } catch (_) { st = null; }
        if (!st || typeof st !== 'object' || !Array.isArray(st.w) || typeof st.s !== 'string') {
            try { _audit_('staff:code-store-reset', '', '', '', '', '', '', 'the set-up code store was unreadable and has been reset - codes issued before no longer work (issue new ones)'); } catch (_) {}
            st = null;
        }
    }
    if (!st) st = { s: '', w: [], b: [], bm: '' };
    if (!st.s) st.s = String(Utilities.getUuid()).replace(/[^0-9a-f]/gi, '') + String(Math.floor(Math.random() * 1e9));
    st.w = st.w.filter(function (x) { return x && typeof x === 'object' && typeof x.n === 'string' && typeof x.h === 'string'; });
    if (!Array.isArray(st.b)) st.b = [];
    return st;
}

/** __66_: save the store: used codes past their 30 minutes and expired codes past a day dropped; capped (oldest dropped, Audit). True when written. */
function _scWrite_(st, nowMs, dropped) {   // __67_ (S160B-F5): dropped (optional list) gets the name of each live code the cap dropped
    try {
        st.w = st.w.filter(function (x) {
            const used = x.u ? Date.parse(x.u) : NaN, exp = Date.parse(x.x);
            if (isFinite(used)) return nowMs - used <= SETUP_REPLAY_MS;
            return isFinite(exp) && nowMs - exp <= SETUP_KEEP_MS;
        });
        st.b = st.b.filter(function (t) { const v = Date.parse(t); return isFinite(v) && nowMs - v <= SETUP_BURST_MS; }).slice(-(SETUP_BURST_N + 5));
        while (st.w.length && (st.w.length > SETUP_MAX_ENTRIES || JSON.stringify(st).length > SETUP_MAX_CHARS)) {
            const x = st.w.shift();
            _audit_('staff:code-dropped', x.nm || '', '', '', '', '', '', 'the set-up code store is full - the oldest code was dropped and no longer works');
            if (Array.isArray(dropped)) dropped.push(String(x.nm || x.n || '?'));   // __67_ (S160B-F5)
        }
        sp.setProperty(SETUP_PROP, JSON.stringify(st));
        return true;
    } catch (e) {
        try { _audit_('staff:code-store-error', '', '', '', '', '', '', 'write failed: ' + String(e).substring(0, 160)); } catch (_) {}
        return false;
    }
}

/** __66_: find the worker for a code. Never writes. An empty col E is allowed (the code registers the new phone). */
function _setupCodeLookup_(name) {
    const key = _rfKey_(name);
    if (!key) return { ok: false, message: 'No name typed - no code made.' };
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const staff = ss.getSheetByName('Staff');
    if (!staff) return { ok: false, message: 'There is no Staff tab - no code made.' };
    const data = staff.getDataRange().getValues();
    let i = -1;
    for (let r = 1; r < data.length; r++) { if (_rfKey_(data[r][0]) === key) { i = r; break; } }
    if (i < 0) return { ok: false, message: 'No worker called "' + String(name).trim() + '" in the Staff tab - no code made. Check the spelling in column A.' };
    const staffName = String(data[i][0]).trim();
    if (String(data[i][2] == null ? '' : data[i][2]).trim().toLowerCase() === 'inactive')
        return { ok: false, message: staffName + ' is marked Inactive in the Staff tab (column C) - no code made.' };
    const dev = String(data[i][4] == null ? '' : data[i][4]).trim();
    let openVisit = false, openStatus = '';
    try {
        const v = ss.getSheetByName('Visits');
        const lr = v ? _latestRowFor_(v, staffName, _readWidth_(v)) : null;
        if (lr && lr.data) { openStatus = String(lr.data[10] || ''); openVisit = !TRAIL_CLOSED_RE.test(openStatus) && openStatus !== ''; }
    } catch (_) {}
    return { ok: true, name: staffName, row: i + 1, deviceTail: dev ? _idTail_(dev) : '', openVisit: openVisit, openStatus: openStatus };
}

/** __66_: make a code for the worker, under the script lock. Returns { ok, code, ... } or { ok: false, message }. */
function _setupCodeIssue_(name) {
    const lock = LockService.getScriptLock();
    let got = false;
    try { got = lock.tryLock(20000); } catch (_) { got = false; }
    if (!got) return { ok: false, message: 'The server is busy - no code was made. Please try again in a minute.' };
    try {
        const look = _setupCodeLookup_(name);   // read again under the lock
        if (!look.ok) return look;
        const now = new Date(), st = _scRead_();
        if (!st) return { ok: false, message: 'The code store could not be read - no code was made. Please try again in a minute.' };
        const code = _scNewCode_(), key = _rfKey_(look.name);
        const had = st.w.some(function (x) { return x.n === key; });
        st.w = st.w.filter(function (x) { return x.n !== key; });   // a new code replaces the old one (and ends its replay time)
        st.w.push({ n: key, nm: look.name.substring(0, 60), h: _scHash_(st.s, key, code), t0: now.toISOString(),
                    x: new Date(now.getTime() + SETUP_TTL_MS).toISOString(), f: 0, u: '', d: '', lk: false });
        const dropped = [];   // __67_ (S160B-F5): workers whose earlier code the cap dropped
        if (!_scWrite_(st, now.getTime(), dropped)) return { ok: false, message: 'The code could not be saved - no code was made. Please try again in a minute.' };
        _audit_('staff:code-issued', look.name, '', '', '', 'setupCode', '',
                'a set-up code was issued (24 hours, one use' + (had ? '; it replaces the previous code' : '') + ') - phone ' +
                (look.deviceTail || 'none') + ' stays registered until the code is used' +
                (look.openVisit ? '; a visit or alarm was open: ' + look.openStatus.substring(0, 60) : '') + '. The code itself is not recorded.');
        return { ok: true, code: code, name: look.name, deviceTail: look.deviceTail, openVisit: look.openVisit, openStatus: look.openStatus, replaced: had,
                 dropped: dropped };
    } catch (err) {
        return { ok: false, message: 'Something went wrong - no code was made: ' + String(err).substring(0, 120) };
    } finally {
        try { SpreadsheetApp.flush(); } catch (_) {}
        lock.releaseLock();
    }
}

/** __66_: the words the administrator sees with the code. */
function _setupCodeText_(r) {
    return 'Code: ' + r.code.substring(0, 3) + ' ' + r.code.substring(3) + '\n\n' +
        '- It works once, for 24 hours. Five wrong tries lock it.' + (r.replaced ? ' It replaces the code made before.' : '') + '\n' +
        '- Tell ' + r.name + ' the code by phone or in person. Never send it by email or text to the lost phone.\n' +
        '- On the new phone: open the app and type the name and this code on the first set-up screen. It needs signal and ' +
        'worker app build __40_ or later. For an older app use "Release a worker\'s phone" instead.\n' +
        (r.deviceTail ? '- ' + r.name + "'s current phone " + r.deviceTail + ' stays registered until the new phone uses the code.\n'
                      : '- ' + r.name + ' has no registered phone yet - the code registers the new one.\n') +
        (r.openVisit ? '- ' + r.name + ' has an open visit or alarm (' + r.openStatus + '). Once the code is used, only the new phone can end or clear it.\n' : '') +
        (r.dropped && r.dropped.length ? '- The code store was full, so the earlier code for ' + r.dropped.join(', ') +
                                         ' no longer works - issue them a new one when they need it.\n' : '') +   // __67_ (S160B-F5)
        '- The code is not kept anywhere you can read it later. Write it down now if you need to.';
}

/** __66_: admin menu "Set up a worker's phone with a code". */
function issueSetupCode() {
    const ui = SpreadsheetApp.getUi();
    const resp = ui.prompt("Set up a worker's phone with a code",
        "Type the worker's name as it is in the Staff tab (column A).\n\nYou get a one-time code for their new or wiped phone. " +
        'Their current phone stays registered until the code is used.', ui.ButtonSet.OK_CANCEL);
    if (resp.getSelectedButton() !== ui.Button.OK) return;
    const look = _setupCodeLookup_(resp.getResponseText());
    if (!look.ok) { ui.alert(look.message); return; }
    if (look.openVisit) {
        const c = ui.alert('Open visit or alarm',
            look.name + ' has an open visit or alarm (' + look.openStatus + ').\n\nWhen the code is used, the new phone becomes the only phone ' +
            'that can end or clear it. An open home-screen alarm comes back on the new phone and ' + look.name + ' clears it with the PIN. ' +
            'A visit, or an alarm raised during a visit, does not come back - phone ' + look.name + ' and close it by hand if needed.\n\nMake a code anyway?',
            ui.ButtonSet.YES_NO);
        if (c !== ui.Button.YES) return;
    }
    const r = _setupCodeIssue_(look.name);
    if (!r.ok) { ui.alert(r.message); return; }
    ui.alert('Set-up code for ' + r.name, _setupCodeText_(r), ui.ButtonSet.OK);
}

/** __66_: one admin email about a claim (restored, locked or burst). Queued like every send; it can never throw into the post. */
function _claimMail_(kind, name, x) {
    try {
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
        const when = _fmtLocal_(new Date(), 'd MMM yyyy, h:mm a');
        let subject, body;
        if (kind === 'restored') {
            subject = 'OTG - ' + String(name).substring(0, 60) + "'s phone was set up with a code (" + org + ')';
            body = '<p><b>' + _h_(name) + "'s phone was set up with a set-up code at " + _h_(when) + '.</b></p>' +
                '<p>New phone ' + _h_(_idTail_(x.dev)) + ' replaced ' + _h_(x.old ? _idTail_(x.old) : 'none (no phone was registered)') +
                (x.build ? ' (worker app ' + _h_(x.build) + ')' : '') + '.</p>' +
                (x.open ? '<p><b>A visit or alarm was open (' + _h_(x.open) + ').</b> The new phone is now the only phone that can end or clear it.</p>' : '') +
                '<p>If you did not expect this, phone ' + _h_(name) + ' now. To take the registration back, issue a new set-up code to ' + _h_(name) +
                ' (OTG Admin &gt; Set up a worker\'s phone with a code) and have ' + _h_(name) + ' use it on their own phone.</p>';
        } else if (kind === 'locked') {
            subject = 'OTG - a set-up code for ' + String(name).substring(0, 60) + ' was locked (' + org + ')';
            body = '<p><b>The set-up code for ' + _h_(name) + ' was locked after 5 wrong tries at ' + _h_(when) + '.</b></p>' +
                '<p>Nothing changed: the registered phone is the same. If ' + _h_(name) + ' was not trying, someone else may have been. ' +
                'Speak to ' + _h_(name) + ' before you issue a new code.</p>';
        } else {
            subject = 'OTG security - many wrong set-up codes tried (' + org + ')';
            body = '<p><b>More than ' + SETUP_BURST_N + ' wrong set-up codes were tried in the last hour (all workers together).</b></p>' +
                '<p>Someone may be guessing codes. Nothing has been blocked: each code still locks after 5 wrong tries. ' +
                'Check the Audit tab (source staff:code-wrong) and tell your IT adviser if it was not your workers.</p>';
        }
        const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' + body +
            '<p style="color:#666;font-size:12px">The code itself is never sent or recorded. ' + _h_(TEMPLATE_BUILD) + '</p></div>';
        const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
        _sendOrQueue_('setup-code-email', function () {
            try { MailApp.sendEmail({ to: to, subject: subject, htmlBody: html }); }
            catch (err) { try { _audit_('staff:code-email-FAILED', name, '', '', '', '', '', kind + ': ' + String(err).substring(0, 160)); } catch (_) {} }
        });
    } catch (err) {
        try { _audit_('staff:code-email-error', name, '', '', '', '', '', kind + ': ' + String(err).substring(0, 160)); } catch (_) {}
    }
}

/** __66_: the burst rule (S158B-Q2): more than 20 wrong tries in an hour, all workers - one admin email an hour; nothing refused. */
function _claimBurst_(st, now) {
    const nowMs = now.getTime();
    const n = st.b.filter(function (t) { const v = Date.parse(t); return isFinite(v) && nowMs - v <= SETUP_BURST_MS; }).length;
    const last = st.bm ? Date.parse(st.bm) : NaN;
    if (n > SETUP_BURST_N && !(isFinite(last) && nowMs - last <= SETUP_BURST_MS)) {
        st.bm = now.toISOString();
        _audit_('staff:code-burst', '', '', '', '', 'claimSetup', '', n + ' wrong set-up codes in the last hour (all workers) - administrator emailed; nothing refused');
        _claimMail_('burst', '', {});
    }
}

/**
 * __66_: what a right code sends back. Details from the new Staff columns; when the phone has never backed up (every detail
 * column it fills is blank - an admin-set slot's columns don't count), from the worker's latest Visits row (names, phones,
 * emails only); else topics only. Topics always come from Staff H, I and J, and
 * an admin-set slot always from Staff.
 */
function _claimReply_(hdr, row, staffName, replay) {
    const c = _stColsFromHdr_(hdr);
    const g = function (h) { return _stCell_(row, c[h]); };
    const t = function (v) { const x = String(v == null ? '' : v).trim(); return _topicOk_(x) ? x : ''; };
    const adm = _stAdminSet_(hdr, row);
    const out = { status: 'success', claim: 'ok', replay: !!replay,
        worker: { name: staffName, phone: g('Worker Phone'), email: g('Worker Email'), topic: t(row[WORKER_TOPIC_COL - 1]) },
        primary: { name: g('Primary Name'), phone: g('Primary Phone'), email: g('Primary Email'), topic: t(row[7]), adminSet: adm.primary },
        escalation: { name: g('Escalation Name'), phone: g('Escalation Phone'), email: g('Escalation Email'), topic: t(row[8]), adminSet: adm.escalation },
        contactsChecked: g('Contacts Checked'),   // __67_ (S160B-F1): always from Staff, also in the visit-row fallback below
        source: 'staff', sourceDate: '', ntfyServer: _ntfyPublicServer_(), backendBuild: TEMPLATE_BUILD };
    // the phone's own backup decides (an admin-set slot's columns are the administrator's, not a backup)
    const own = STAFF_DETAIL_COLS.filter(function (h) { return !(adm.primary && /^Primary /.test(h)) && !(adm.escalation && /^Escalation /.test(h)); });
    if (own.some(function (h) { return g(h) !== ''; })) return out;
    out.source = 'topics';
    try {
        const v = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        const lr = v ? _latestRowFor_(v, staffName, _readWidth_(v)) : null;
        if (lr && lr.data) {
            const d = lr.data;
            const s = function (k) { return String(d[k] == null ? '' : d[k]).trim().substring(0, STAFF_DETAIL_MAX); };
            out.worker.phone = s(3);
            if (!adm.primary) { out.primary.name = s(4); out.primary.phone = s(5); out.primary.email = s(6); }
            if (!adm.escalation) { out.escalation.name = s(7); out.escalation.phone = s(8); out.escalation.email = s(9); }
            out.source = 'visit';
            const ts = d[0] instanceof Date ? d[0] : new Date(d[0]);
            out.sourceDate = isNaN(ts.getTime()) ? '' : String(_fmtLocal_(ts, 'yyyy-MM-dd')).substring(0, 10);
        }
    } catch (_) {}
    return out;
}

/**
 * __66_: POST action claimSetup (gate-neutral; runs under the doPost lock). Sent by worker __40_ or later with the name, the
 * code, the new device ID and the worker build. A right code: the code is used up first, then Staff col E and Trusted Phone
 * become this phone, Audit staff:restored, one admin email, and the worker's saved details come back. Anything else: a short
 * reason that never says whether the name exists; nothing written but the try count. The code is never logged.
 */
function handleClaimSetup(p) {
    const now = new Date(), nowMs = now.getTime();
    const code = String(p.code == null ? '' : p.code).replace(/\D/g, '');
    const dev = String(p.deviceId == null ? '' : p.deviceId).trim();
    const build = String(p['Worker Build'] == null ? '' : p['Worker Build']).replace(/[^A-Za-z0-9_.\- ]/g, '').substring(0, 40);
    const typed = String(p['Worker Name'] == null ? '' : p['Worker Name']).trim().substring(0, NAME_MAX_CHARS);
    const refuse = function (reason) { return { status: 'error', claim: 'refused', reason: reason, message: CLAIM_MSG[reason] }; };
    let staff, data, st;
    try {
        staff = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (!staff) return refuse('busy');
        data = staff.getDataRange().getValues();
        st = _scRead_();
        if (!st) return refuse('busy');
    } catch (e) {
        try { _audit_('staff:code-error', typed, '', '', '', 'claimSetup', p.idempotencyKey, String(e).substring(0, 160)); } catch (_) {}
        return refuse('busy');
    }
    const key = _rfKey_(typed);
    let i = -1;
    for (let r = 1; key && r < data.length; r++) { if (_rfKey_(data[r][0]) === key) { i = r; break; } }
    const staffName = i >= 0 ? String(data[i][0]).trim() : typed;
    const ent = key ? st.w.filter(function (x) { return x.n === key; })[0] : null;
    const tail = ' - phone ' + _idTail_(dev) + (build ? ', app ' + build : '');
    const note = function (src, why, burst) {   // Audit; a guess also counts toward the burst email
        if (burst) { st.b.push(now.toISOString()); _claimBurst_(st, now); }
        const saved = _scWrite_(st, nowMs);   // __67_ (S160B-F4): the caller answers busy when the store was not saved
        _audit_(src, staffName, '', '', '', 'claimSetup', p.idempotencyKey, why + tail + (saved ? '' : ' - the code store could not be saved, so this try was not counted (answered busy)'));
        return saved;
    };
    const ans = function (saved, reason) { return refuse(saved ? reason : 'busy'); };   // __67_ (S160B-F4)
    if (!dev || dev.length > 120) { return ans(note('staff:code-wrong', 'no usable device ID was sent - refused', false), 'code'); }
    if (i < 0) { return ans(note('staff:code-wrong', 'a set-up code was tried for a name that is not in the Staff tab', true), 'code'); }
    if (!ent) { return ans(note('staff:code-wrong', 'a set-up code was tried, but no code has been issued for this worker', true), 'code'); }
    if (String(data[i][2] == null ? '' : data[i][2]).trim().toLowerCase() === 'inactive') { return ans(note('staff:code-wrong', 'the worker is marked Inactive - refused', false), 'code'); }
    if (ent.lk) { return ans(note('staff:code-locked', 'a try on a locked code (5 wrong tries) - refused', !code || _scHash_(st.s, key, code) !== ent.h), 'locked'); }
    const bound = String(data[i][4] == null ? '' : data[i][4]).trim();
    const right = code.length === 6 && _scHash_(st.s, key, code) === ent.h;
    const usedMs = ent.u ? Date.parse(ent.u) : NaN;
    if (isFinite(usedMs)) {
        if (right && ent.d === dev && nowMs - usedMs <= SETUP_REPLAY_MS && bound === dev) {
            _audit_('staff:code-replay', staffName, '', '', '', 'claimSetup', p.idempotencyKey, 'the same phone asked again with its used code - the same details sent again; nothing changed' + tail);
            return _claimReply_(data[0], data[i], staffName, true);
        }
        return ans(note('staff:code-wrong', 'the code has already been used' + (right ? ' (by another phone, or Staff col E has changed since)' : ''), !right), 'code');
    }
    if (!(nowMs <= Date.parse(ent.x))) {
        if (right) { return ans(note('staff:code-expired', 'the right code, but it expired at ' + _fmtLocal_(new Date(ent.x), 'd MMM yyyy, h:mm a'), false), 'expired'); }
        return ans(note('staff:code-wrong', 'a wrong code (the code has expired anyway)', true), 'code');
    }
    if (!right) {
        ent.f = (Number(ent.f) || 0) + 1;
        if (ent.f >= SETUP_MAX_TRIES) {
            ent.lk = true;
            if (!note('staff:code-locked', 'wrong code - try ' + ent.f + ' of ' + SETUP_MAX_TRIES + '; the code is now locked', true))
                return refuse('busy');   // __67_ (S160B-F4): not saved, so not locked - no locked email (S161B-D1)
            _claimMail_('locked', staffName, {});
            return refuse('locked');
        }
        return ans(note('staff:code-wrong', 'wrong code - try ' + ent.f + ' of ' + SETUP_MAX_TRIES, true), 'code');
    }
    // A right code: __67_ (S160B-F3) find or add the Staff columns first - if that fails the code stays unused and the
    // answer is busy. Then use the code up (a failed write changes nothing), then the swap.
    let cols;
    try { cols = _stCols_(staff, true); }
    catch (err) {
        try { _audit_('staff:code-error', staffName, '', '', '', 'claimSetup', p.idempotencyKey,
                      'the Staff set-up columns could not be found or added, so the code was not used (answered busy): ' + String(err).substring(0, 160) + tail); } catch (_) {}
        return refuse('busy');
    }
    ent.u = now.toISOString(); ent.d = dev;
    if (!_scWrite_(st, nowMs)) return refuse('busy');
    staff.getRange(i + 1, 5).setValue(_cell_(dev));
    if (cols['Trusted Phone']) staff.getRange(i + 1, cols['Trusted Phone']).setValue(_cell_(dev));
    let open = '';
    try {
        const v = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Visits');
        const lr = v ? _latestRowFor_(v, staffName, _readWidth_(v)) : null;
        if (lr && lr.data) { const s = String(lr.data[10] || ''); if (s && !TRAIL_CLOSED_RE.test(s)) open = s.substring(0, 60); }
    } catch (_) {}
    _audit_('staff:restored', staffName, '', '', '', 'claimSetup', p.idempotencyKey,
            'phone ' + _idTail_(dev) + ' replaced ' + (bound ? _idTail_(bound) : 'none (Staff col E was empty)') + ' by a set-up code' +
            (build ? ' (app ' + build + ')' : '') + (open ? '; a visit or alarm was open (' + open + ') - the new phone is now the one that can end or clear it' : ''));
    _claimMail_('restored', staffName, { dev: dev, old: bound, open: open, build: build });
    const w = Math.max(staff.getLastColumn(), 1);
    return _claimReply_(staff.getRange(1, 1, 1, w).getValues()[0], staff.getRange(i + 1, 1, 1, w).getValues()[0], staffName, false);
}
// __66_ END OF SECTION B

// ==========================================
// __66_ SECTION C (session S158B, 24 Nov 2026) - ADMIN-SET SHARED CONTACTS.
// Design: S155B note section 13; S158B design check Q4, Q5 (Russell: "Agree to all").
//   - A contact slot whose "... Set By Admin" mark is on belongs to the sheet: contactsUpdate and updateStaffStatus skip it.
//   - "Set a contact for workers" copies one contact into each matching Staff row, turns the mark on, and vouches for the
//     phone in col E (Trusted Phone) only on rows never vouched before or already matching (Q4).
//   - The sync sends the admin-set slots (meta.orgContacts) only to the phone in col E when it equals Trusted Phone.
//   - Release writes Trusted Phone = "released" (Q5), so a phone registered by name later needs a set-up code.
// ==========================================

const STAFF_TRUST_RELEASED = 'released';
const CONTACT_SLOTS = {
    primary:    { label: 'Primary',    topicCol: 8, name: 'Primary Name',    phone: 'Primary Phone',    email: 'Primary Email',    mark: 'Primary Set By Admin' },
    escalation: { label: 'Escalation', topicCol: 9, name: 'Escalation Name', phone: 'Escalation Phone', email: 'Escalation Email', mark: 'Escalation Set By Admin' }
};

/**
 * __66_: meta.orgContacts for the sync, or null. Absent when no slot is admin-set. { trusted: false } when one is but this
 * phone is not the trusted one (col E empty, another phone, or not equal to Trusted Phone). { trusted: true, primary?,
 * escalation? } with only the admin-set slots otherwise. Never to the master key.
 */
function _stOrgContacts_(hdr, row, deviceId, isHQ) {
    if (isHQ) return null;
    const adm = _stAdminSet_(hdr, row);
    if (!adm.primary && !adm.escalation) return null;
    const c = _stColsFromHdr_(hdr);
    const bound = String(row[4] == null ? '' : row[4]).trim(), dev = String(deviceId == null ? '' : deviceId).trim();
    const trusted = _stCell_(row, c['Trusted Phone']);
    if (!bound || bound !== dev || trusted !== bound) return { trusted: false };
    const out = { trusted: true };
    ['primary', 'escalation'].forEach(function (k) {
        if (!adm[k]) return;
        const S = CONTACT_SLOTS[k];
        const tp = String(row[S.topicCol - 1] == null ? '' : row[S.topicCol - 1]).trim();
        out[k] = { name: _stCell_(row, c[S.name]), phone: _stCell_(row, c[S.phone]), email: _stCell_(row, c[S.email]), topic: _topicOk_(tp) ? tp : '' };
    });
    return out;
}

/** __66_ (S158B-Q5): Release marks Trusted Phone "released" (when the column exists). Called under Release's lock. Never throws. */
function _stTrustReleased_(row) {
    try {
        const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        const c = _stColsFromHdr_(sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0])['Trusted Phone'];
        if (c) sh.getRange(row, c).setValue(STAFF_TRUST_RELEASED);
    } catch (_) {}
}

/** __66_: the menu functions the dialog calls work only from the Sheet's own menu (not from a web page). */
function _contactUiGuard_() {
    try { SpreadsheetApp.getUi(); return null; } catch (_) { return { ok: false, message: 'This only works from the Sheet menu (OTG Admin).' }; }
}

/** __66_: admin menu "Set a contact for workers" - a small form (ui.prompt has only one field). */
function setContactForWorkers() {
    const html = HtmlService.createHtmlOutput(_contactDialogHtml_()).setWidth(480).setHeight(660);
    SpreadsheetApp.getUi().showModalDialog(html, 'Set a contact for workers');
}
/** __66_: the dialog's Check button. */
function contactPreview(form) { const g = _contactUiGuard_(); return g || _contactPlan_(form, false); }
/** __66_: the dialog's Set button. */
function contactApply(form) { const g = _contactUiGuard_(); return g || _contactPlan_(form, true); }

/**
 * __66_: plan (apply false) or do (apply true) "Set a contact for workers". form: { slot: primary | escalation, name, phone,
 * email, topic, makeTopic, target, confirmReplace }. Writes, under the script lock, into each Staff row the target matches:
 * the slot's name, phone, email, topic (H or I) and mark (TRUE); Trusted Phone = col E only where it was blank or already
 * equal. Replacing a different existing topic needs confirmReplace (the second OK). The topic is never written to the Audit.
 */
function _contactPlan_(form, apply) {
    form = form || {};
    const on = function (v) { return v === true || v === 'true' || v === 'on'; };
    const clean = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().substring(0, n); };
    const slot = (form.slot === 'primary' || form.slot === 'escalation') ? form.slot : '';
    if (!slot) return { ok: false, message: 'Choose Primary or Escalation.' };
    const S = CONTACT_SLOTS[slot];
    const name = clean(form.name, 60), phone = clean(form.phone, STAFF_DETAIL_MAX), email = clean(form.email, STAFF_DETAIL_MAX);
    const make = on(form.makeTopic), target = clean(form.target, 500);
    let topic = clean(form.topic, 64);
    if (!name) return { ok: false, message: "Type the contact's name." };
    if (!make && !_topicOk_(topic))
        return { ok: false, message: topic ? 'That topic has a character ntfy does not allow - use letters, digits, - and _ only.' : 'Paste the contact\'s ntfy topic, or tick "Make one for me".' };
    if (!target) return { ok: false, message: "Say who: All, a group name, or workers' names separated by commas." };
    let lock = null;
    if (apply) {
        lock = LockService.getScriptLock();
        let got = false;
        try { got = lock.tryLock(20000); } catch (_) { got = false; }
        if (!got) return { ok: false, message: 'The server is busy - nothing changed. Please try again in a minute.' };
    }
    try {
        const staff = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (!staff) return { ok: false, message: 'There is no Staff tab - nothing changed.' };
        const data = staff.getDataRange().getValues();
        const rows = [];
        for (let r = 1; r < data.length; r++) {
            const nm = String(data[r][0] == null ? '' : data[r][0]).trim();
            if (nm && _targetMatch_(target.toLowerCase(), nm.toLowerCase(), String(data[r][3] == null ? '' : data[r][3]).toLowerCase())) rows.push(r);
        }
        if (!rows.length) return { ok: false, message: 'No worker in the Staff tab matches "' + target + '" - nothing changed.' };
        const cols0 = _stColsFromHdr_(data[0]);
        const replace = [], needCode = [], vouch = [];
        rows.forEach(function (r) {
            const nm = String(data[r][0]).trim();
            const cur = String(data[r][S.topicCol - 1] == null ? '' : data[r][S.topicCol - 1]).trim();
            if (cur && (make || cur !== topic)) replace.push(nm);
            const dev = String(data[r][4] == null ? '' : data[r][4]).trim(), tr = _stCell_(data[r], cols0['Trusted Phone']);
            if (!dev) needCode.push(nm + ' (no phone registered yet)');
            else if (!tr || tr === dev) vouch.push(r);
            else needCode.push(nm + ' (the phone changed since it was last vouched for)');
        });
        const res = { ok: true, slot: S.label, workers: rows.length, names: rows.map(function (r) { return String(data[r][0]).trim(); }).slice(0, 40),
                      replace: replace.length, replaceNames: replace.slice(0, 40), needCode: needCode.slice(0, 40), needCodeCount: needCode.length };
        // __69_ (S166-D3): warn about a blank phone or email - no blocking, no extra emails
        const _warn = [];
        if (!phone) _warn.push('No phone number: this contact gets no text messages, and there is no number on record to phone them.');
        if (!email) _warn.push('No email: this contact gets no alert emails (push only).');
        if (_warn.length) res.warn = _warn.join(' ');
        if (!apply) return res;
        if (replace.length && !on(form.confirmReplace))
            return { ok: false, needConfirm: true, replace: replace.length,
                     message: 'This changes the push topic for ' + replace.length + ' worker(s). Whoever follows their current ' + S.label.toLowerCase() +
                              ' topic stops getting their alerts. Make sure the new contact has subscribed first, then tick the box and press Set again.' };
        if (make) topic = _workerTopicNew_();
        const cols = _stCols_(staff, true);
        rows.forEach(function (r) {
            staff.getRange(r + 1, cols[S.name]).setValue(_cell_(name));
            staff.getRange(r + 1, cols[S.phone]).setValue(phone ? _stValue_(S.phone, phone) : '');
            staff.getRange(r + 1, cols[S.email]).setValue(_cell_(email));
            staff.getRange(r + 1, S.topicCol).setValue(_cell_(topic));
            staff.getRange(r + 1, cols[S.mark]).setValue(true);
        });
        vouch.forEach(function (r) {
            const dev = String(data[r][4]).trim();
            if (_stCell_(data[r], cols0['Trusted Phone']) !== dev) staff.getRange(r + 1, cols['Trusted Phone']).setValue(_cell_(dev));
        });
        _audit_('staff:contact-set', target.substring(0, 60), '', '', '', 'setContact', '',
                S.label + ' contact "' + name.substring(0, 40) + '" set by an administrator for ' + rows.length + ' worker(s) (topic ' +
                (make ? 'made by the server' : 'pasted') + '; ' + replace.length + ' topic(s) replaced; ' + needCode.length +
                ' need a set-up code to load it on their phone). The topic itself is not recorded.');
        let guide = '';
        try { const u = String(_settings_().workerAppUrl || ''); if (/^https:\/\//i.test(u)) guide = u.replace(/[^\/]*$/, '') + 'ntfy_contact_guide.html'; } catch (_) {}
        res.topic = topic; res.subscribe = _ntfyPublicServer_() + '/' + topic; res.guide = guide;
        return res;
    } catch (err) {
        return { ok: false, message: 'Something went wrong - some rows may have changed: ' + String(err).substring(0, 120) };
    } finally {
        if (lock) { try { SpreadsheetApp.flush(); } catch (_) {} lock.releaseLock(); }
    }
}

/** __66_: the dialog page. Everything shown comes back as text (textContent), never as HTML. */
function _contactDialogHtml_() {
    return '<!DOCTYPE html><html><head><base target="_top"><style>' +
        'body{font-family:Arial,sans-serif;font-size:13px;color:#111}label{display:block;margin-top:8px;font-weight:bold}' +
        'label.n{font-weight:normal;margin-top:2px}input[type=text]{width:100%;box-sizing:border-box;padding:4px}' +
        '#out{margin-top:10px;white-space:pre-wrap;border:1px solid #bbb;padding:6px;display:none}button{margin:10px 6px 0 0}' +
        '</style></head><body><form id="f" onsubmit="return false">' +
        '<label>Which contact</label><label class="n"><input type="radio" name="slot" value="primary" checked> Primary</label>' +
        '<label class="n"><input type="radio" name="slot" value="escalation"> Escalation</label>' +
        '<label>Name</label><input type="text" name="name" maxlength="60">' +
        '<label>Phone</label><input type="text" name="phone" maxlength="120">' +
        '<label>Email</label><input type="text" name="email" maxlength="120">' +
        '<label>ntfy topic (paste the one the contact subscribed to)</label><input type="text" name="topic" maxlength="64">' +
        '<label class="n"><input type="checkbox" name="makeTopic"> Make one for me (then send the contact the subscribe link)</label>' +
        '<label>Who</label><input type="text" name="target" maxlength="500" placeholder="All, a group name, or names separated by commas">' +
        '<div id="conf" style="display:none"><label class="n"><input type="checkbox" name="confirmReplace"> ' +
        '<span id="confText"></span></label></div>' +
        '<button type="button" onclick="go(false)">Check</button><button type="button" id="setBtn" onclick="go(true)" disabled>Set the contact</button>' +
        '<button type="button" onclick="google.script.host.close()">Close</button></form><div id="out"></div><script>' +
        'function v(){var f=document.getElementById("f"),o={};["name","phone","email","topic","target"].forEach(function(k){o[k]=f[k].value;});' +
        'o.slot=f.querySelector("input[name=slot]:checked").value;o.makeTopic=f.makeTopic.checked;o.confirmReplace=f.confirmReplace.checked;return o;}' +
        'function show(t){var d=document.getElementById("out");d.style.display="block";d.textContent=t;}' +
        'function go(a){show("Working...");var r=google.script.run.withSuccessHandler(function(x){done(x,a);}).withFailureHandler(function(e){show("Error: "+e.message);});' +
        'if(a)r.contactApply(v());else r.contactPreview(v());}' +
        'function done(x,a){if(!x.ok){if(x.needConfirm){document.getElementById("conf").style.display="block";' +
        'document.getElementById("confText").textContent="I understand the push topic changes for "+x.replace+" worker(s).";}show(x.message);return;}' +
        'var t=x.slot+" contact for "+x.workers+" worker(s): "+x.names.join(", ")+".";' +
        'if(x.replace){t+="\\n\\n"+x.replace+" of them have a different topic now - it will be replaced.";document.getElementById("conf").style.display="block";' +
        'document.getElementById("confText").textContent="I understand the push topic changes for "+x.replace+" worker(s).";}' +
        'if(x.needCodeCount)t+="\\n\\nThese need a set-up code before their phone loads the contact: "+x.needCode.join(", ")+".";' +
        'if(x.warn)t+="\\n\\nWarning: "+x.warn;' +   // __69_ (S166-D3): on Check and after Set
        'if(!a){t+="\\n\\nPress Set the contact to save it.";document.getElementById("setBtn").disabled=false;}' +
        'else{t="Done. "+t+"\\n\\nTopic: "+x.topic+"\\nSubscribe link for the contact: "+x.subscribe+(x.guide?"\\nContact guide: "+x.guide:"")+' +
        '"\\n\\nNext: use Send a test to a contact before anyone relies on it.";document.getElementById("setBtn").disabled=true;}show(t);}' +
        '</script></body></html>';
}

/** __66_: admin menu "Send a test to a contact" - one push and one email to a worker's Primary or Escalation contact. */
function sendContactTest() {
    const ui = SpreadsheetApp.getUi();
    const a = ui.prompt('Send a test to a contact', "Type the worker's name as it is in the Staff tab (column A).", ui.ButtonSet.OK_CANCEL);
    if (a.getSelectedButton() !== ui.Button.OK) return;
    const b = ui.prompt('Send a test to a contact', 'Which contact? Type P for Primary or E for Escalation.', ui.ButtonSet.OK_CANCEL);
    if (b.getSelectedButton() !== ui.Button.OK) return;
    ui.alert(_contactTest_(a.getResponseText(), b.getResponseText()).message);
}

/** __66_: the test itself (from Staff: the slot's topic in H or I and its email column). Audit staff:contact-test. */
function _contactTest_(name, which) {
    const slot = /^\s*e/i.test(String(which || '')) ? 'escalation' : (/^\s*p/i.test(String(which || '')) ? 'primary' : '');
    if (!slot) return { ok: false, message: 'Type P or E - nothing sent.' };
    const S = CONTACT_SLOTS[slot];
    const staff = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
    if (!staff) return { ok: false, message: 'There is no Staff tab - nothing sent.' };
    const data = staff.getDataRange().getValues(), key = _rfKey_(name);
    let i = -1;
    for (let r = 1; key && r < data.length; r++) { if (_rfKey_(data[r][0]) === key) { i = r; break; } }
    if (i < 0) return { ok: false, message: 'No worker called "' + String(name).trim() + '" in the Staff tab - nothing sent.' };
    const worker = String(data[i][0]).trim(), c = _stColsFromHdr_(data[0]);
    const topic = String(data[i][S.topicCol - 1] == null ? '' : data[i][S.topicCol - 1]).trim();
    const email = _stCell_(data[i], c[S.email]), cname = _stCell_(data[i], c[S.name]) || 'the ' + S.label.toLowerCase() + ' contact';
    const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
    const words = 'This is a test from ' + org + '. You are set as ' + worker + "'s " + S.label.toLowerCase() +
                  ' contact for lone worker alerts. No action needed. If this arrived with your phone locked, real alerts will reach you too.';
    let push = 'no topic', mail = 'no email';
    if (_topicOk_(topic)) {
        try { const r = _sendNtfy(topic, 'Test - ' + org + ' safety contact', words, 'urgent', 'white_check_mark', null); push = (r && r.ok) ? 'sent' : 'FAILED' + (r && r.code ? ' (HTTP ' + r.code + ')' : ''); }
        catch (e) { push = 'FAILED (' + String(e).substring(0, 60) + ')'; }
    }
    if (/@/.test(email)) {
        try { MailApp.sendEmail({ to: email, subject: 'Test - ' + org + ' safety contact', htmlBody: '<p>' + _h_(words) + '</p>' }); mail = 'sent'; }
        catch (e) { mail = 'FAILED (' + String(e).substring(0, 60) + ')'; }
    }
    _audit_('staff:contact-test', worker, '', '', '', 'contactTest', '', S.label + ' contact test: push ' + push + ', email ' + mail + ' (topic not recorded)');
    return { ok: push === 'sent' || mail === 'sent', push: push, mail: mail,
             message: S.label + ' contact for ' + worker + ' (' + cname + '): push ' + push + ', email ' + mail + '.\n\nAsk ' + cname + ' whether both arrived.' };
}

/** __66_: admin menu "Stop setting a contact by admin" - the mark goes off for the chosen workers and slot; the values stay. */
function stopAdminContact() {
    const ui = SpreadsheetApp.getUi();
    const a = ui.prompt('Stop setting a contact by admin', "Who? All, a group name, or workers' names separated by commas.", ui.ButtonSet.OK_CANCEL);
    if (a.getSelectedButton() !== ui.Button.OK) return;
    const b = ui.prompt('Stop setting a contact by admin', 'Which contact? Type P for Primary or E for Escalation.\n\nThe contact details stay; each worker can then change them on the phone.', ui.ButtonSet.OK_CANCEL);
    if (b.getSelectedButton() !== ui.Button.OK) return;
    ui.alert(_contactStop_(a.getResponseText(), b.getResponseText()).message);
}

/** __66_: turn the mark off (under the script lock). Audit staff:contact-unset. */
function _contactStop_(target, which) {
    const slot = /^\s*e/i.test(String(which || '')) ? 'escalation' : (/^\s*p/i.test(String(which || '')) ? 'primary' : '');
    if (!slot) return { ok: false, message: 'Type P or E - nothing changed.' };
    const S = CONTACT_SLOTS[slot], t = String(target == null ? '' : target).trim().substring(0, 500);
    if (!t) return { ok: false, message: 'No one named - nothing changed.' };
    const lock = LockService.getScriptLock();
    let got = false;
    try { got = lock.tryLock(20000); } catch (_) { got = false; }
    if (!got) return { ok: false, message: 'The server is busy - nothing changed. Please try again in a minute.' };
    try {
        const staff = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Staff');
        if (!staff) return { ok: false, message: 'There is no Staff tab - nothing changed.' };
        const data = staff.getDataRange().getValues(), c = _stColsFromHdr_(data[0])[S.mark];
        if (!c) return { ok: false, message: 'There is no "' + S.mark + '" column - nothing to stop.' };
        const done = [];
        for (let r = 1; r < data.length; r++) {
            const nm = String(data[r][0] == null ? '' : data[r][0]).trim();
            if (!nm || !_targetMatch_(t.toLowerCase(), nm.toLowerCase(), String(data[r][3] == null ? '' : data[r][3]).toLowerCase())) continue;
            if (!_stOn_(data[r][c - 1])) continue;
            staff.getRange(r + 1, c).setValue('');
            done.push(nm);
        }
        if (!done.length) return { ok: true, message: 'No matching worker had an admin-set ' + S.label.toLowerCase() + ' contact - nothing changed.' };
        _audit_('staff:contact-unset', t.substring(0, 60), '', '', '', 'stopContact', '', S.label + ' contact no longer set by the administrator for ' + done.length + ' worker(s); the details stay and each phone may change them');
        return { ok: true, message: 'Done. ' + S.label + ' contact is no longer set by the administrator for: ' + done.join(', ') + '.\n\nThe details stay in the Staff tab. Each worker can now change them on the phone.' };
    } catch (err) {
        return { ok: false, message: 'Something went wrong - some rows may have changed: ' + String(err).substring(0, 120) };
    } finally {
        try { SpreadsheetApp.flush(); } catch (_) {}
        lock.releaseLock();
    }
}
// __66_ END OF SECTION C

// ==========================================
// __69_ (session S184, Tue 1 Dec 2026, Opus 5.5 High) - design note claude/S183_design_note_69.md
//   S180-2 / S180-5 / S180-6 / R14  AI Scribe: per-template switch (Templates AJ), never Note to Self or an alarm post,
//                                   a held-back copy of the answers, after the lock, email only, version-sorted model chooser
//   S177-Q1 / S177-T2 / S176        outside-service failures recorded (no lock, no read) and reported: admin email for a
//                                   failed alarm push (engine watcher), "Outside services" in the daily health email
//   S177-T3                         Diagnostics also try the trip trail request and what3words
//   C1-lite (F137-1 / RV3, S183-F5) the duplicate-post memory keeps 500 short hashes (IDEM_KEYS_V2); the old list is read only
//   Group B                         S132-1 Check route link, S132-3 labels, F131-1, S166-D3, S161BR-F2, F135-1, R31, S183-F1
// ==========================================

// ---------------------------------------------------------------- outside-service failures (S183 design 2.3)

const SVCF_PREFIX = 'SVCF1_';
const SVCF_KEEP_MS = 48 * 3600000;          // the engine watcher (every 5 minutes) and the daily health email delete older entries
const SVCF_CAP = 1000;                      // __70_ (S185R1-F1): at most this many records (about 230 KB at the worst size)
const PUSHFAIL_REPEAT_MS = 30 * 60000;      // at most one admin email every 30 minutes while pushes keep failing
const PUSHFAIL_LIST_MAX = 50;
const ROAD_FAIL_AUDIT_S = 1800;             // one distance:road-FAILED Audit row per reason every 30 minutes

/**
 * __69_: record one outside-service failure. One Script Property with a unique name - no lock, no read, so two runs at once
 * cannot lose an entry. kind: alarmpush, allclearpush, sms, road, ai. Never throws; never sends anything.
 */
function _svcFail_(kind, worker, detail) {
    try {
        const ms = Date.now();
        const key = SVCF_PREFIX + String(kind) + '_' + ms + '_' + Math.random().toString(36).substring(2, 6);
        const val = new Date(ms).toISOString() + '|' + String(worker == null ? '' : worker).replace(/[|\r\n]+/g, ' ').substring(0, 60) +
                    '|' + String(detail == null ? '' : detail).replace(/[|\r\n]+/g, ' ').substring(0, 120);
        sp.setProperty(key, val);
    } catch (_) {}
}

/** __69_: every Script Property, or null when they cannot be read. Never throws. */
function _svcAllProps_() {
    try { return sp.getProperties() || {}; } catch (_) { return null; }
}

/** __69_: the recorded failures of one kind (or every kind when kind is ''), newer than sinceMs, oldest first. */
function _svcList_(kind, sinceMs, props) {
    const out = [];
    const all = props || _svcAllProps_() || {};
    Object.keys(all).forEach(function (k) {
        if (k.indexOf(SVCF_PREFIX) !== 0) return;
        const bits = k.substring(SVCF_PREFIX.length).split('_');
        if (bits.length < 3) return;
        if (kind && bits[0] !== kind) return;
        const ms = Number(bits[1]);
        if (!isFinite(ms) || ms <= (sinceMs || 0)) return;
        const v = String(all[k] == null ? '' : all[k]);
        const a = v.indexOf('|'), b = a < 0 ? -1 : v.indexOf('|', a + 1);
        out.push({ key: k, kind: bits[0], ms: ms, worker: a < 0 ? '' : v.substring(a + 1, b < 0 ? v.length : b), detail: b < 0 ? '' : v.substring(b + 1) });
    });
    out.sort(function (x, y) { return x.ms - y.ms; });
    return out;
}

/**
 * __69_ / __70_ (S185R1-F1): delete failure records older than 48 hours, then keep at most SVCF_CAP of the rest. Over the cap the
 * oldest go first, and a failed alarm push the administrator has not yet been emailed about (newer than PUSHFAIL_NOTICED_MS)
 * goes last (S187-D2). Run by the engine watcher every 5 minutes and by the daily health email. No lock. Never throws.
 */
function _svcPrune_(now) {
    try {
        const all = _svcAllProps_();
        if (!all) return;
        const cut = (now ? new Date(now).getTime() : Date.now()) - SVCF_KEEP_MS;
        const left = [];
        Object.keys(all).forEach(function (k) {
            if (k.indexOf(SVCF_PREFIX) !== 0) return;
            const bits = k.substring(SVCF_PREFIX.length).split('_');
            const ms = Number(bits[1]);
            if (isFinite(ms) && ms < cut) { try { sp.deleteProperty(k); } catch (_) {} }
            else left.push({ k: k, kind: bits[0], ms: isFinite(ms) ? ms : 0 });
        });
        if (left.length <= SVCF_CAP) return;
        let noticed = 0;
        try { noticed = Number(sp.getProperty('PUSHFAIL_NOTICED_MS') || 0) || 0; } catch (_) { noticed = 0; }
        const late = function (x) { return (x.kind === 'alarmpush' && x.ms > noticed) ? 1 : 0; };
        left.sort(function (a, b) { return (late(a) - late(b)) || (a.ms - b.ms); });
        left.slice(0, left.length - SVCF_CAP).forEach(function (x) { try { sp.deleteProperty(x.k); } catch (_) {} });
    } catch (_) {}
}

/**
 * __69_ (S177-Q1): record the failed contact pushes of one alarm message, after that message's last send. fails:
 * [{ who: primary|escalation, r: the _sendNtfy answer, mailed?: true|false }]. emailOnFile: { primary, escalation } (true =
 * the contact has an email address, so the alert email was tried) when the code does not know per contact. Never throws.
 */
function _pushFailRecord_(kind, worker, fails, title, emailOnFile) {
    try {
        (fails || []).forEach(function (f) {
            const r = f.r;
            const code = (r && r.code) ? 'HTTP ' + r.code : 'no answer';
            let em = '';
            if (f.mailed === true) em = 'email sent instead';
            else if (f.mailed === false) em = 'no email';
            else if (emailOnFile) em = emailOnFile[f.who] ? 'alert email tried' : 'no email address';
            _svcFail_(kind, worker, [f.who, code, em, String(title == null ? '' : title).substring(0, 60)].filter(Boolean).join('; '));
        });
    } catch (_) {}
}

/** __69_ (S176, S177-T2): a road lookup failed with a key set. One record each time; one Audit row per reason every 30 minutes. */
function _roadFail_(which, why) {
    try {
        _svcFail_('road', '', which + ': ' + why);
        const ck = 'ROADFAIL_' + (which + '_' + why).replace(/[^A-Za-z0-9]/g, '').substring(0, 80);
        let c = null;
        try { c = CacheService.getScriptCache(); } catch (_) { c = null; }
        if (c) { try { if (c.get(ck)) return; c.put(ck, '1', ROAD_FAIL_AUDIT_S); } catch (_) {} }
        _audit_('distance:road-FAILED', '', '', '', '', which === 'trail' ? 'getDistanceWithTrail' : 'getDistance', '',
                'road distance lookup failed (' + (which === 'trail' ? 'GPS trail' : 'start to end') + '): ' + String(why).substring(0, 160) +
                ' - the phone uses its next way of measuring (the start-to-end route, or straight lines). At most one of these rows every 30 minutes for the same reason.');
    } catch (_) {}
}

/**
 * __69_ (S177-Q1): the engine watcher's own step. A failed alarm push to a contact -> one email to the Health address (or the
 * script owner) at the next watcher run, then at most one every 30 minutes while failures continue. Never throws; it runs
 * after the engine check, so an error here cannot stop the engine-stopped alert.
 */
function _pushFailWatch_() {
    try {
        const nowMs = Date.now();
        const noticed = Number(sp.getProperty('PUSHFAIL_NOTICED_MS') || 0) || 0;
        const list = _svcList_('alarmpush', noticed);
        if (!list.length) return;
        const lastAt = Number(sp.getProperty('PUSHFAIL_NOTICE_AT') || 0) || 0;
        if (lastAt && nowMs - lastAt < PUSHFAIL_REPEAT_MS) return;   // the entries wait for the next email
        const org = (CONFIG.ORG_NAME && !String(CONFIG.ORG_NAME).includes('%%')) ? CONFIG.ORG_NAME : 'OTG';
        const to = (CONFIG.HEALTH_EMAIL && String(CONFIG.HEALTH_EMAIL).includes('@')) ? CONFIG.HEALTH_EMAIL : Session.getEffectiveUser().getEmail();
        const shown = list.slice(-PUSHFAIL_LIST_MAX);
        const lines = shown.map(function (x) {
            return '<li>' + _h_(_fmtLocal_(new Date(x.ms), 'd MMM, h:mm:ss a')) + ' - ' + _h_(x.worker || 'worker not recorded') + ': ' + _h_(x.detail) + '</li>';
        }).join('');
        const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">' +
            '<p><b>An alarm push to a contact was not accepted by the push service' + (list.length > 1 ? ' (' + list.length + ' times)' : '') +
            '.</b> The contact may not have heard the alarm on their phone. Each line shows the time, the worker, which contact, ' +
            'the push service\'s answer, whether an email went to that contact, and the message.</p><ul>' + lines + '</ul>' +
            (list.length > shown.length ? '<p>... and ' + (list.length - shown.length) + ' earlier.</p>' : '') +
            '<p><b>What to do now</b></p><ol>' +
            '<li>Phone the contact now and check they know about the alarm.</li>' +
            '<li>Phone the worker.</li>' +
            '<li>Check the contact\'s ntfy app is subscribed to the right topic.</li></ol>' +
            '<p>If every push failed, the push service or the proxy may be down - run System Diagnostics (OTG Admin menu).</p>' +
            '<p style="color:#666;font-size:12px">You get at most one of these every 30 minutes while pushes keep failing. ' +
            'Sent by the engine watcher (checkEngineWatch). ' + _h_(TEMPLATE_BUILD) + '</p></div>';
        // __70_ (S185R1-F2): the 30-minute limit is written BEFORE the email. If it cannot be written, nothing is sent (otherwise the
        // same email would go every 5 minutes); if the email then fails, the next try is 30 minutes away and the entries stay.
        try { sp.setProperty('PUSHFAIL_NOTICE_AT', String(nowMs)); }
        catch (we) {
            _audit_('watch:push-failed-notice-error', '', '', '', '', '', '', 'the 30-minute limit could not be saved, so no email was sent: ' + String(we).substring(0, 110));
            return;
        }
        MailApp.sendEmail({ to: to, subject: 'OTG - an alarm push to a contact FAILED (' + org + ')', htmlBody: html });
        sp.setProperty('PUSHFAIL_NOTICED_MS', String(list[list.length - 1].ms));
        _audit_('watch:push-failed-notice', '', '', '', '', '', '', list.length + ' failed alarm push(es) to contacts - HQ told by email');
    } catch (err) {
        try { _audit_('watch:push-failed-notice-error', '', '', '', '', '', '', String(err).substring(0, 160)); } catch (_) {}
    }
}

/**
 * __69_ (S177-T2, S176): the "Outside services" section of the daily health email - last 24 hours. bad = any failure (turns the
 * subject to the warning form). The alert-email row repeats the existing DAILY_FAIL_COUNT. Never throws.
 */
function _svcHealth_(now, failCount) {
    try {
        const nowMs = new Date(now).getTime();
        const props = _svcAllProps_();
        const rowHtml = function (label, valueHtml) {
            return '<tr><td style="padding:10px 12px;border-top:1px solid #eee">' + label + '</td><td style="padding:10px 12px;border-top:1px solid #eee">' + valueHtml + '</td></tr>';
        };
        const head = '<h3 style="margin:20px 0 12px;font-size:15px;color:#1e3a5f">Outside services <em style="font-weight:normal;font-size:13px;color:#888">(last 24 hours)</em></h3>' +
            '<table style="border-collapse:collapse;width:100%;background:#fff;border-radius:4px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)">' +
            '<tr style="background:#e8edf3"><th style="text-align:left;padding:10px 12px;font-size:13px">Service</th><th style="text-align:left;padding:10px 12px;font-size:13px">Failed</th></tr>';
        if (!props) {
            return { bad: false, html: head + rowHtml('Failure records', '<strong style="color:#e67e22">Could not be read this time</strong>') + '</table>' };
        }
        const day = _svcList_('', nowMs - 86400000, props);
        let bad = false;
        const cell = function (kind, colour) {
            const xs = day.filter(function (x) { return x.kind === kind; });
            if (!xs.length) return '<strong style="color:#27ae60">0</strong>';
            bad = true;
            const last = xs[xs.length - 1];
            return '<strong style="color:' + colour + '">' + xs.length + '</strong><br><span style="font-size:11px;color:#888">Latest ' +
                   _h_(_fmtLocal_(new Date(last.ms), 'd MMM, h:mm a')) + (last.worker ? ' - ' + _h_(last.worker) : '') + ': ' + _h_(last.detail) + '</span>';
        };
        const smsProv = String(CONFIG.SMS_PROVIDER || '').trim().toLowerCase();
        const smsOff = !smsProv || smsProv.indexOf('%%') > -1 || smsProv === 'none' || smsProv === 'disabled';
        const orsKey = String(CONFIG.ORS_API_KEY || '');
        const roadOff = !orsKey || orsKey.indexOf('%%') > -1 || orsKey.length < 5;
        const fc = Number(failCount) || 0;
        if (fc > 0) bad = true;
        const rows = [
            rowHtml('Alarm pushes to contacts that failed', cell('alarmpush', '#c0392b')),
            rowHtml('All Clear pushes that failed', cell('allclearpush', '#c0392b')),
            rowHtml('Alert emails that failed <em style="font-size:11px;color:#888">(since last report)</em>',
                    '<strong style="color:' + (fc > 0 ? '#c0392b' : '#27ae60') + '">' + fc + '</strong>'),
            rowHtml('Text messages that failed', smsOff ? '<span style="color:#888">Switched off</span>' : cell('sms', '#c0392b')),
            rowHtml('Road distance lookups that failed', roadOff ? '<span style="color:#888">No key - distance not looked up</span>' : cell('road', '#e67e22')),
            rowHtml('AI Scribe failures', _geminiKey_() ? cell('ai', '#e67e22') : '<span style="color:#888">Off (no key)</span>')
        ];
        return { bad: bad, html: head + rows.join('') + '</table>' +
            (bad ? '<div style="background:#fef9ec;border-left:4px solid #e67e22;padding:12px 16px;margin-top:12px;border-radius:0 4px 4px 0">' +
                   '<strong style="color:#e67e22">&#9888; An outside service failed in the last 24 hours.</strong> A failed alarm push also sends its own email ' +
                   'within about 5 minutes. Run System Diagnostics to check each service.</div>' : '') };
    } catch (e) {
        return { bad: false, html: '' };
    }
}

// ---------------------------------------------------------------- AI Scribe (S183 design 2.1)

const AI_ALARM_WORDS = ['PANIC', 'DURESS', 'SOS', 'EMERGENCY', 'OVERDUE', 'WELFARE'];
const AI_SKIP_KEYS = ['Signature', 'GPS', 'Last Known GPS', 'Photo 1', 'Photo 2', 'Photo 3', 'Photo 4'];
const AI_HEADING = 'AI summary - written by an AI from the answers below. Check it against them.';
const AI_HELD_LINE = 'Locations, links, emails and phone numbers that could be recognised were not sent to the AI - see the answers below.';   // __70_: never claims more than the code does
const GEMINI_MODEL_CACHE_KEY = 'GEMINI_MODEL_V2';
const GEMINI_MODEL_CACHE_S = 21600;
const GEMINI_STABLE_RE = /^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/;
const AI_LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'\]\)]+/gi;
const AI_MAP_HOST_RE = /(?:google\.[a-z.]+\/maps|maps\.google\.|goo\.gl\/maps|maps\.app\.goo\.gl|openstreetmap\.|osm\.org|what3words\.com|w3w\.co|maps\.apple\b|bing\.com\/maps|waze\.com|g\.co\/kgs|\bhere\.com|mapquest\.)/i;   // __70_ (S185R2-F3): + maps.apple, g.co/kgs, here.com, mapquest
const AI_BARE_MAP_RE = /\b(?:[a-z0-9-]+\.)*(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|goo\.gl\/maps|maps\.app\.goo\.gl|openstreetmap\.org|osm\.org|what3words\.com|w3w\.co|maps\.apple(?:\.com)?\b|bing\.com\/maps|waze\.com|g\.co\/kgs|here\.com|mapquest\.[a-z.]+)[^\s<>"']*/gi;
const AI_GEO_URI_RE = /\bgeo:[^\s<>"']+/gi;
const AI_W3W_RE = /\/\/\/[^\s.\/]+\.[^\s.\/]+\.[^\s.\/]+/g;
const AI_COORD_RE = /-?\d{1,3}\.\d{3,}\s*[,;]?\s*-?\d{1,3}\.\d{3,}/g;
const AI_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const AI_PHONE_NZ_RE = /\b(\+?6[14][\s-]?|0)[289][0-9][\s-]?[0-9]{3}[\s-]?[0-9]{3,4}\b/g;   // the pattern smartScribe used on notes
const AI_PHONE_ANY_RE = /(?:\+|\b0)\d[\d\s-]{6,}\d/g;                                          // any number starting + or 0, 8+ digits
// __70_ (S185R2-F2): a number followed by a degree sign (with any minutes, seconds and N S E W after it), and any single decimal
// number with 4 or more decimal places in the range of a latitude or longitude (labelled, separate, JSON, slash, URL-encoded).
const AI_DEGREE_RE = /-?\d{1,3}(?:\.\d+)?\s*\u00b0(?:\s*\d{1,2}(?:\.\d+)?\s*['\u2032])?(?:\s*\d{1,2}(?:\.\d+)?\s*["\u2033])?(?:\s*[NSEWnsew]\b)?/g;
const AI_DECIMAL_RE = /(^|[^\d.])(-?\d{1,3}\.\d{4,})(?!\d)/g;
// __70_ (S185R2-F1): a run starting with +, ( or a 0 at a word start, of digits, spaces and ( ) . -, holding 8 or more digits.
const AI_PHONE_RUN_RE = /(?:\+|\(|\b0)[\d\s().\-]*\d/g;
const AI_TYPED_DATE_RE = /^\d{1,2}[\s.\/-]\d{1,2}[\s.\/-]\d{2,4}$/;   // a typed date (01-12-2026, 01.12.2026, 01/12/2026) stays

/** __69_: the Gemini key when one is really set (length over 10, no placeholder), else ''. */
function _geminiKey_() {
    const k = String(CONFIG.GEMINI_API_KEY == null ? '' : CONFIG.GEMINI_API_KEY).trim();
    return (k.length > 10 && k.indexOf('%%') < 0) ? k : '';
}

/** __69_: one text value with every location, map link, what3words address, email and phone number taken out. Pure. */
function _aiCleanText_(s) {
    let t = String(s == null ? '' : s);
    t = t.replace(AI_LINK_RE, function (u) { return AI_MAP_HOST_RE.test(u) ? '[link held back]' : u; });
    t = t.replace(AI_BARE_MAP_RE, '[link held back]');
    t = t.replace(AI_GEO_URI_RE, '[location held back]');
    t = t.replace(AI_W3W_RE, '[link held back]');
    t = t.replace(AI_COORD_RE, '[location held back]');
    t = t.replace(AI_DEGREE_RE, '[location held back]');   // __70_ (S185R2-F2)
    t = t.replace(AI_DECIMAL_RE, function (m, pre, num) { return Math.abs(parseFloat(num)) <= 180 ? pre + '[location held back]' : m; });
    t = t.replace(AI_EMAIL_RE, '[email held back]');
    t = t.replace(AI_PHONE_NZ_RE, '[phone held back]');
    t = t.replace(AI_PHONE_ANY_RE, function (m) { return AI_TYPED_DATE_RE.test(m.trim()) ? m : '[phone held back]'; });   // a typed date stays (__70_: also . and /)
    t = t.replace(AI_PHONE_RUN_RE, function (m) {   // __70_ (S185R2-F1): (03) 545 1234, +64 (0)21 ..., 021.555.1234
        if (m.replace(/\D/g, '').length < 8) return m;
        return AI_TYPED_DATE_RE.test(m.trim()) ? m : '[phone held back]';
    });
    return t;
}

/**
 * __69_ (S180-2): the copy of the answers that may go to the AI. Built from the report, never the sheet: internal _ fields,
 * signature, GPS-named fields, photos and data: values dropped; every remaining value (and label) cleaned by _aiCleanText_.
 * The email still prints the original answers, so nothing is lost. Pure.
 */
function _aiSafeAnswers_(reportObj) {
    const out = {};
    Object.keys(reportObj || {}).forEach(function (k) {
        if (String(k).charAt(0) === '_') return;
        if (AI_SKIP_KEYS.indexOf(k) > -1) return;
        if (/\bgps\b/i.test(k)) return;
        const v = reportObj[k];
        if (v === null || v === undefined) return;
        let s = (typeof v === 'object') ? JSON.stringify(v) : String(v);
        if (/^\s*data:/i.test(s)) return;
        s = s.replace(/\{\{PHOTO_\d+\}\}/g, '').trim();
        if (!s) return;
        out[_aiCleanText_(k)] = _aiCleanText_(s);
    });
    return out;
}

/**
 * __69_ (S180-2, S183-F4): the AI text for one form email, or null. AI only when ALL hold: a key is set; not Note to Self;
 * the template's Templates column AJ (headed "AI Scribe") says Yes; the post is not an alarm. Never throws.
 */
function _aiScribeFor_(p, reportObj, notes, safeTName, aiCell, aiHdr) {
    try {
        if (!_geminiKey_()) return null;
        if (safeTName === 'note to self') return null;
        if (_hdrNorm_(aiHdr) !== _hdrNorm_(AI_SCRIBE_HEADER)) return null;
        if (String(aiCell == null ? '' : aiCell).trim().toLowerCase() !== 'yes') return null;
        const st = String((p && p['Alarm Status']) || '').toUpperCase();
        if (AI_ALARM_WORDS.some(function (w) { return st.indexOf(w) > -1; })) return null;
        const text = smartScribe(_aiSafeAnswers_(reportObj), String((p && p['Template Name']) || ''), notes, p && p['Worker Name']);
        return text ? { text: text } : null;
    } catch (e) {
        _svcFail_('ai', p && p['Worker Name'], 'error: ' + String(e).substring(0, 100));
        return null;
    }
}

/** __69_: the AI block of the form email (above the notes, which stay as they are). */
function _aiEmailBlock_(text) {
    return '<div style="background:#eef2ff;padding:15px;border-radius:8px;margin-bottom:20px;border-left:4px solid #6366f1;">' +
        '<p style="margin:0 0 8px 0;font-size:12px;font-weight:bold;color:#4338ca;">' + _h_(AI_HEADING) + '</p>' +
        '<p style="white-space:pre-wrap;margin:0;font-size:14px;line-height:1.6;">' + _h_(text) + '</p>' +
        '<p style="margin:10px 0 0 0;font-size:12px;color:#6b7280;">' + _h_(AI_HELD_LINE) + '</p></div>';
}

/** __69_: "3.8" -> [3, 8]. */
function _geminiVer_(v) { return String(v || '0').split('.').map(function (x) { return parseInt(x, 10) || 0; }); }

/**
 * __69_ (S180-5, S183-F3): choose the Gemini model. Stable "gemini-<version>-flash" or "-flash-lite" names that support
 * generateContent; newest version first, plain Flash before Flash-Lite at the same version; if none, the old "any flash, then
 * any pro" rule. useCache: the 6-hour cache first. Returns { model, candidates, capable, why }. Never throws.
 */
function _geminiChoose_(apiKey, useCache, noStore) {   // __70_: noStore - do not save the choice in the 6-hour memory (Diagnostics)
    let cache = null;
    try { cache = CacheService.getScriptCache(); } catch (_) { cache = null; }
    if (useCache && cache) {
        try { const c = cache.get(GEMINI_MODEL_CACHE_KEY); if (c) return { model: c, candidates: [c], capable: [c], why: 'cached' }; } catch (_) {}
    }
    try {
        const resp = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + apiKey, { method: 'get', muteHttpExceptions: true });
        const code = resp.getResponseCode();
        if (code !== 200) return { model: null, candidates: [], capable: [], why: 'the model list answered HTTP ' + code };
        const models = (JSON.parse(resp.getContentText()) || {}).models || [];
        const capable = models.filter(function (m) { return m && m.name && m.supportedGenerationMethods && m.supportedGenerationMethods.indexOf('generateContent') > -1; })
                              .map(function (m) { return String(m.name).replace(/^models\//, ''); });
        const cand = capable.filter(function (n) { return GEMINI_STABLE_RE.test(n); }).sort(function (a, b) {
            const ma = GEMINI_STABLE_RE.exec(a), mb = GEMINI_STABLE_RE.exec(b);
            const va = _geminiVer_(ma[1]), vb = _geminiVer_(mb[1]);
            for (let i = 0; i < Math.max(va.length, vb.length); i++) { const d = (vb[i] || 0) - (va[i] || 0); if (d) return d; }
            return (ma[2] ? 1 : 0) - (mb[2] ? 1 : 0);
        });
        let model = cand[0] || null, why = model ? 'newest stable Flash' : '';
        if (!model) {
            model = capable.find(function (m) { return m.indexOf('flash') > -1; }) || capable.find(function (m) { return m.indexOf('pro') > -1; }) || null;
            why = model ? 'no stable gemini-N-flash name listed - the old rule (any flash, then any pro)' : 'no model that can write text is listed';
        }
        if (model && cache && !noStore) { try { cache.put(GEMINI_MODEL_CACHE_KEY, model, GEMINI_MODEL_CACHE_S); } catch (_) {} }
        return { model: model, candidates: cand.length ? cand : (model ? [model] : []), capable: capable, why: why };
    } catch (e) {
        return { model: null, candidates: [], capable: [], why: 'the model list could not be read (' + String(e).substring(0, 60) + ')' };
    }
}

/**
 * __69_ (R14): one generateContent call; on a 404 the cache is cleared and ONE more model is tried - the one the reply names
 * (when the list holds it), else the next candidate. At most two generate calls. opts.model: start with this model.
 * Returns { ok, text, code, model, tried, why, body }. Never throws.
 */
function _geminiGenerate_(apiKey, text, opts) {
    const tried = [];
    let model = opts && opts.model;
    if (!model) { const ch = _geminiChoose_(apiKey, true); model = ch.model; if (!model) return { ok: false, tried: tried, why: ch.why || 'no model' }; }
    let last = { ok: false, tried: tried, why: 'not tried' };
    for (let attempt = 0; attempt < 2 && model; attempt++) {
        tried.push(model);
        let code = 0, body = '';
        try {
            const resp = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + apiKey,
                { method: 'post', contentType: 'application/json', payload: JSON.stringify({ contents: [{ parts: [{ text: text }] }] }), muteHttpExceptions: true });
            code = resp.getResponseCode(); body = String(resp.getContentText() || '');
        } catch (e) {
            return { ok: false, tried: tried, model: model, why: 'no answer (' + String(e).substring(0, 60) + ')' };
        }
        if (code === 200) {
            let out = '';
            try { const j = JSON.parse(body); out = String(j.candidates[0].content.parts[0].text || ''); } catch (_) { out = ''; }
            if (attempt === 1) { try { CacheService.getScriptCache().put(GEMINI_MODEL_CACHE_KEY, model, GEMINI_MODEL_CACHE_S); } catch (_) {} }
            return { ok: true, text: out, code: code, model: model, tried: tried };
        }
        last = { ok: false, code: code, model: model, tried: tried, why: 'HTTP ' + code, body: body.substring(0, 300) };
        if (code !== 404 || attempt === 1) return last;
        try { const c = CacheService.getScriptCache(); try { c.remove(GEMINI_MODEL_CACHE_KEY); } catch (_) { c.put(GEMINI_MODEL_CACHE_KEY, '', 1); } } catch (_) {}
        const fresh = _geminiChoose_(apiKey, false);
        const named = (body.match(/models\/[A-Za-z0-9._-]+/g) || []).map(function (x) { return x.replace(/^models\//, ''); })
                          .filter(function (n) { return n !== model && fresh.capable.indexOf(n) > -1; });
        const next = named[0] || fresh.candidates.filter(function (n) { return n !== model; })[0] || null;
        try { const c2 = CacheService.getScriptCache(); try { c2.remove(GEMINI_MODEL_CACHE_KEY); } catch (_) { c2.put(GEMINI_MODEL_CACHE_KEY, '', 1); } } catch (_) {}
        if (!next) { last.why = 'HTTP 404 and no other model to try'; return last; }
        model = next;
    }
    return last;
}

/** __69_ (S132-1): a Google Maps directions link for a trip's saved route ('lat,lng;lat,lng'): first to last point through up
 *  to 8 evenly spaced points, or '' when fewer than 2 points. Built from numbers only. Pure. */
function _travelRouteLink_(trail) {
    const pts = String(trail == null ? '' : trail).split(/[;|]/).map(function (seg) {
        const a = seg.split(','), lat = parseFloat(a[0]), lng = parseFloat(a[1]);
        return (isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) ? [lat, lng] : null;
    }).filter(Boolean);
    if (pts.length < 2) return '';
    const f = function (p) { return p[0].toFixed(5) + ',' + p[1].toFixed(5); };
    const mid = [];
    const inner = pts.length - 2;
    const n = Math.min(8, inner);
    for (let i = 1; i <= n; i++) mid.push(pts[Math.round(i * (inner + 1) / (n + 1))]);
    return 'https://www.google.com/maps/dir/?api=1&origin=' + f(pts[0]) + '&destination=' + f(pts[pts.length - 1]) +
           (mid.length ? '&waypoints=' + mid.map(f).join('%7C') : '') + '&travelmode=driving';
}

// ---------------------------------------------------------------- C1-lite: duplicate-post memory (S183 design 5)

const IDEM_V2_KEY = 'IDEM_KEYS_V2';
const IDEM_V2_MAX = 500;

/** __69_ (C1-lite): a short hash of an idempotency key (53 bits, base 36, at most 11 characters). Plain code, no platform call. */
function _idemHash_(str) {
    const s = String(str);
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
        const ch = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
// __69_ END OF SECTION
