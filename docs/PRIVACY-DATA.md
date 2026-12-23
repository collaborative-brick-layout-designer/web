# Personal data map

What the server stores about people, where, and what happens to it.
Whoever runs a server is the data controller for it: this file is for
them, and for anyone answering a privacy request.

Kept in step with the code: `apps/server/src/privacy/collect.ts` reads
every table marked **Export: yes** for "Download my data", and
`privacyExport.test.ts` fails when a table is added that is neither read
there nor listed in `NO_PERSONAL_DATA`, or when a table is missing here.

Times are stored as Unix milliseconds. Nothing in the database records IP
addresses or browser user agents: the server reads the user agent only to
count browser vs desktop requests (`metrics/activity.ts`, counts only) and
to check the desktop app's version, and its web server log (stdout) is the
host's to keep or not.

## Cookies

All are set by the server for itself, can't be read by scripts, and none is
used to follow anyone.

| Cookie | What it is for | How long |
|---|---|---|
| `cld_session` | keeps you signed in | as long as the sign-in lasts (Admin › Site settings › Sign-in) |
| `cld_signup` | lets a "confirm your email" link keep the password chosen at sign-up, in the browser that signed up; every sign-up sets one | 24 hours |
| `cld_oauth_…`, `cld_pending_link` | carry one sign-in with GitHub, Google or single sign-on from its start to its end, and linking it to an account | minutes |
| `cld_device` | marks a browser that signed in with the account's password before, so wrong passwords typed elsewhere don't make it wait at sign-in; it signs nobody in | a year after the last sign-in; it stops working when the password changes or the account's other browsers are signed out |

`cld_device` holds a random id, the time and a signature. Nothing about it is
stored: only a count of its wrong passwords, in memory, for a while.

## Accounts and sign-in

| Table | Personal data | Export | Notes |
|---|---|---|---|
| `users` | email, display name, avatar URL, password hash, admin/moderator flags, created and last-seen times, when the email address was confirmed (`email_proven_at`), deletion and restriction dates, when their browsers were last signed out all together (`signed_out_at`) | yes (no hash) | `last_seen_at` is one time, rounded, no history. `email_proven_at` is one time: when the person first opened a link sent to their address or signed in with a provider that vouches for it (accounts linked to GitHub before it existed got the upgrade's time); null until then. Invites and hand-overs sent to an address only reach an account with it set. |
| `sessions` | which browsers are signed in, since when (`created_at`) and until when, when each was last used (`last_used_at`, to the nearest 5 minutes) and a rough browser name (`device`, e.g. "Firefox on Linux") | yes (no ids) | The id is a hash of the cookie: a secret. `created_at` is kept so a sign-in ends at its longest (Admin › Site settings › Sign-in); sessions from before it existed got the upgrade's time. The full user agent is never stored. Shown to the person under Profile › Browsers and devices, where they can sign each out. |
| `api_tokens` | desktop sign-ins: name, prefix and last 4 characters, scopes, last used | yes (no hash) | Revoked rows are kept so the Devices list can show them. |
| `device_codes` | desktop sign-in codes a person approved or denied | yes (no codes) | Expire after minutes. |
| `oauth_accounts` | the Google / GitHub / OIDC account id linked, and for single sign-on the issuer that handed out the id (`issuer`) | yes | The issuer is kept so a changed `OIDC_ISSUER_URL` can't map old ids to new people. Links made before it was kept get it filled in the next time that person signs in. |
| `email_verifications` | open "confirm your email" links | yes (no token) | |
| `password_resets` | open "Forgot password?" links: when asked for, when they end | yes (no token) | Only a hash of the link is kept. A link works once, for an hour; it's deleted when used, when a newer one is asked for, or when the password changes, and expired ones are swept with old sign-ins. |
| `user_preferences` | theme, text size, help and tour settings | yes | |

## Clubs

| Table | Personal data | Export | Notes |
|---|---|---|---|
| `orgs` | `created_by` (who started it) | as "clubs-started" | The club's own data otherwise. |
| `org_members` | membership and role | yes | |
| `member_roles` | which club roles a member holds | yes | Go with the membership. |
| `club_logos` | a club's logo picture (WebP), who set it and when | no (the club's own data; in the club's download as club-logo.webp) | |
| `club_roles` | a club's roles and what each allows | no (the club's own data; in the club's download) | |
| `org_invites` | invited email, who invited | yes (no token) | Either side's. |
| `org_join_requests` | request and its note | yes | |
| `org_part_libraries` | none | no | Club settings. |

## Things people make

| Table | Personal data | Export | Notes |
|---|---|---|---|
| `layouts` | owner, creator, title, the layout itself; `deleted_author_id` | yes, own layouts as `.bld-layout` files | Background pictures live on disk in `bgimages/<layout id>.<ext>` and go inside the `.bld-layout`. |
| `layout_updates` | recent edits waiting to be folded in | inside the layout file | |
| `layout_collaborators` | who a layout is shared with, and their role | yes | |
| `layout_invites` | invited email, who sent it | yes (no token) | Pending ones go when the layout changes hands. |
| `layout_transfers` | who offered a layout to which email | yes (no token) | |
| `modules` | owner, creator, title, the module, its picture | yes, own modules as `.bld-layout` + picture | |
| `module_versions` | who saved each version, and its note | yes (metadata) | |
| `layout_versions` | a layout's earlier versions (the whole layout), who kept each, its name, and who edited since the one before | yes (metadata, for the versions you kept or edited) | Go with the layout. Erasing an account takes it off the editors of every version; the versions stay with the layout. Thinned out nightly: the newest per day for 30 days, per week for 26 weeks; ones kept before a big change for 30 days; named ones (the newest 50) until the layout goes. |
| `module_collaborators` | shares | yes | |
| `module_transfers` | offers | yes (no token) | |
| `module_invites` | who invited which email to a module, and the role | yes (no token) | Pending ones go when the module changes hands. |
| `module_club_shares` | which clubs a module is shared with read-only, and who shared it | yes (the sharer's and the owner's download; the club's download) | Go with the module or the club. A module kept in Recently deleted keeps them, and a restore puts them back. |
| `club_partner_requests` | a request for two clubs to be partners: the clubs, who sent it, who answered and when, and whether it was declined | yes (the sender's and the answerer's download; both clubs' downloads) | Go with either club. Taken back: deleted. Accepted: deleted (the partnership is kept instead). Declined: kept, so it isn't sent again at once. |
| `club_partners` | two clubs that are partners: since when, which asked, who accepted | yes (the accepter's download; both clubs' downloads) | Go when either club ends it, or with either club. |
| `module_club_offers` | a club's module offered one off to another club: the clubs, who offered it, who answered and when | yes (the offerer's and the answerer's download; both clubs' downloads) | Go with the module or either club. Taken back or accepted: deleted. Declined: kept, so it isn't offered again at once. |
| `module_share_parts` | which custom parts someone (or a club) has only because a module that uses them was shared with them | yes | Worked out again whenever the module is saved, shared or unshared; go with the module's share, the module, the part, the person or the club. |
| `layout_shared_modules` | which shared modules are placed in a layout, and at which version (no names) | yes (the layout owner's download) | Kept by the server from the layouts it stores; goes with the layout. The module's owner sees counts and club names from it, never a layout's title. |
| `layout_visits` | when each person last had a layout open (a time only) | yes (your download) | Stamped when you leave a layout and when it opens, so "Updated while you were away" lists only what changed since. Goes with the layout or your account. |
| `custom_parts` | owner, creator, the part's XML and picture | yes, own parts as XML + picture | The XML may name an author. |
| `custom_part_collaborators` | shares | yes | |
| `custom_part_invites` | who invited which email to a custom part, and the role | yes (no token) | Pending ones go when the part changes hands. |
| `custom_part_set_shares` | which custom parts someone has only because a set of them was shared with them | yes | Go with the set's share: taking the set back, leaving it or deleting it removes them, and the parts too. |
| `venue_library` | owner, creator, the venue | yes, own venues as JSON | |
| `rolling_stock` | owner, creator, the engine or car (number, name, size, look, notes) | yes | |
| `trash_items` | a layout, module or venue its owner deleted (all of it, gzipped), who deleted it, when, and when it goes for good | yes (what, when and when it goes; the owner's own also as files, in `recently-deleted/`) | Recently deleted: kept 30 days so it can be restored, then erased by the hourly privacy clean-up. Erasing an account or a club erases its trash with it. Deleting from Recently deleted erases it at once, its background picture too, and leaves an audit event (who, what kind, its title). A layout's public link isn't kept: a restored layout is private until it's shared again. Restoring something whose maker's account was erased meanwhile credits it "Builder #…", as the account's other club things were. |
| `part_libraries` | none | no | Installed by site admins. |

## Public catalog

| Table | Personal data | Export | Notes |
|---|---|---|---|
| `catalog_items` | owner, title, description, tags | yes | Public while published. Modules, parts, layouts and venues. |
| `catalog_item_versions` | who submitted and who reviewed, notes; a published layout or venue copy | yes (metadata; published layouts and venues as files in `catalog/`) | A published layout is a cleaned copy: no history, collaborators, comments, chat, local file paths, background picture, venue notes or budget. A venue leaves out its notes. For a short while (November 2026) a layout copy was stored with its budget; it was never handed out (every copy is cleaned again on the way out), and the one-time fix `strip-catalog-budgets` (`CBLD_DATA_FIX`) removes it from the stored copies. It changes only `doc_snapshot` of those rows, never anyone's own layout. Backups made before it ran still hold those budgets until they age out, as does the copy the fix makes first (`cbld-before-fix-strip-catalog-budgets.sqlite`), until the host deletes it. |
| `catalog_copies` | who added which item | yes | |
| `catalog_collections` | curator, title, description, notes | yes | |
| `catalog_collection_covers` | uploaded cover pictures, uploader | yes, pictures in `covers/` | Re-encoded, no picture metadata. |
| `catalog_item_covers` | uploaded cover pictures for catalog items, uploader | yes, pictures in `covers/` | Re-encoded, no picture metadata. Deleted with the item. |
| `catalog_collection_items`, `catalog_collection_modules`, `catalog_collection_parts` | none | no | Which things are in a collection. |

## Moderation, limits and records

| Table | Personal data | Export | Notes |
|---|---|---|---|
| `warnings` | warnings and notes to a person, the reason, who sent and read them | yes | Also used for "your download is ready" notes. |
| `notification_settings` | how a person wants notifications: per type, email mode, push, quiet hours, time zone, summary times, per-club choices | yes | Deleted with the account. |
| `notification_deliveries` | which notifications were (or wait to be) emailed to a person, and when | yes | Deleted with the notification or the account. |
| `push_subscriptions` | the browsers a person asked for pop-up notifications on: a rough name ("Firefox on Linux"), when, the push service's address and the browser's encryption keys, and which sign-in it belongs to | yes, without the address and keys | Deleted when that browser is signed out or its sign-in runs out, when the person removes it, when the push service says it's gone, and with the account. |
| `notification_digests` | the daily and weekly summary emails sent to a person (when, how many items) | yes | Keeps a summary from being sent twice. Deleted with the account. |
| `notifications` | what the site told a person (plain-text title and body, which may name the person who did it), when they read it and how they answered | yes | One row per person (docs/notifications.md). Read ones are cleared 180 days after they were read by the hourly privacy clean-up; unread ones and warnings stay. |
| `limit_overrides` | a person's own limits, suspension and its reason | yes | |
| `usage_daily` | per-person daily counts (requests, uploads, bytes) | yes | Numbers only; swept after `USAGE_RETENTION_DAYS`. |
| `daily_stats` | none | no | Site-wide daily numbers. |
| `audit_events` | who did what to which thing, with a JSON payload; some payloads name an email (invites, admin actions) | yes | No IP addresses or user agents. A refused live edit notes the sender's app as a rough name ("Firefox on Linux", "Desktop app 2.0.12"), shown to site admins only and removed with the other personal fields after the audit retention period. A deleted layout's own rows stay (its `layout_id` has no foreign key), with a `layout_delete` (by its owner) or `admin_layout_delete` row naming who deleted it, its title and whether it was the person's or a club's; site admins read them under Admin › Audit log › Deleted layouts. A site admin who opens someone else's layout to look at it (read only, from Admin › Layouts) leaves one `admin_layout_view` row per layout per 10 minutes, naming the admin, the layout and its owner or club; it is shown only under Admin › Audit log, not in the layout's own history, and the owner isn't notified. The same row (with `trashed: true`) is written when a site admin looks at a layout waiting in Recently deleted (Admin › Layouts › Recently deleted, read only, no restore). They're kept, trimmed and scrubbed on account erasure like every other audit row. |
| `platform_settings` | `updated_by` (the admin who last saved) | as "site-settings-changes" | Not personal data, but a secret: the SMTP password (`smtp_pass`) is stored encrypted (AES-256-GCM). The key is the file `cbld-secret.key` beside the database (mode 0600), or `CBLD_SECRET_KEY`; it is never in the database and never in a backup, so a copy of the database alone doesn't give the password. It is never exported or shown: Admin › Site settings says only whether one is set. One saved by an older version is encrypted at the first start of this one; backups made before that hold it as it was until they age out. |
| `data_fixes` | none | no | Which one-time data fixes the server has run, when, and how many values or documents each changed (counts only). The fixes: `clamp-drawing-values` (drawing settings saved out of range) and `strip-catalog-budgets` (the budget stored in old published layout copies). `strip-catalog-budgets` also writes one `data_fix` row to `audit_events`, with counts and no person. |
| `data_exports` | data downloads: about whom, asked by whom, when | yes | Files in `exports/<id>.zip` next to the database. |
| `privacy_requests` | requests logged by admins: type, the account or (with no account) who asked in the admin's words, dates, notes | yes | Closed ones are deleted after the records setting. After an erasure the request keeps the pseudonym. |
| `privacy_request_events` | the history of a request (which admin did what) | with its request | |
| `erasures` | none: a pseudonym, when, how, counts | no | Deleted after the records setting. |

## Files outside the database

| Where | What | Export |
|---|---|---|
| `bgimages/<layout id>.<ext>` | layout background pictures | inside the layout's `.bld-layout` |
| `exports/<id>.zip` | data downloads | n/a (it is the download) |
| `BACKUPS_DIR/cbld-*.sqlite.gz` | nightly database copies (7 daily, 3 weekly, 12 monthly) | no: they are copies of the above |

## The demo

"Try the demo" makes a private demo space for each visitor: a `users` row
with `is_demo_account` set, a made-up name ("Demo builder 7f3a"), a
`demo-…@demo.invalid` address (no real email, no password) and
`demo_expires_at`, the end of its one sign-in: a fixed time after it was made, 1 hour by default (an admin may set 30 minutes, 2, 6 or 24 hours; `platform_settings.demo_space_minutes`). Its `sessions` row records
no user agent, device name or IP. The space gets a copy of the samples, and anything the
visitor makes is stored like anyone's. It can't invite, share, make public
links, join clubs, send to the catalog, upload parts or connect a desktop
app, so nothing it makes outlives it; a background picture is at most 2 MB.

The space, everything it owns (layouts and their history, modules and their
versions, venues, background pictures, preferences) and its sign-in are
deleted when its time is up (its `demo_expires_at`), or a minute after its
sign-in ends. A site-wide demo reset only refreshes the samples and ends
nobody's visit early. The clean-up runs at start-up and
every few minutes, by the clock, so a closed tab or a restart leaves nothing
behind. Each deletion writes one `demo_space_deleted` audit event with the
counts (no names or contents); audit events are kept as above.

The samples live under the template account `demo-account`, which belongs
to nobody and is never signed in to, so it can't download its data.

## The desktop app

The desktop app keeps its layouts on the computer. On the server it has
only its sign-in (`api_tokens`, and the `device_codes` row it was approved
with) and whatever it publishes, which is stored like anything made on the
website. "Download my data" includes all of it.

## Deleting an account

"Delete my account" (Profile) waits first: 14 days by default, 7 to 30
in Admin › Settings › Privacy (`PRIVACY_DELETION_GRACE_DAYS` forces it).
The person is signed out of every browser; desktop sign-ins are refused
with `403 account_pending_deletion` (the desktop shows why). Signing back
in cancels it. An admin's "Delete" in Admin › Users erases at once.

When the account is erased (`privacy/accountDeletion.ts`):

| Data | What happens |
|---|---|
| `users`, `sessions`, `api_tokens`, `device_codes`, `oauth_accounts`, `email_verifications`, `password_resets`, `user_preferences` | deleted |
| `org_members`, `org_join_requests` | deleted. A club they were the **last admin** of gets a new admin, chosen by what their roles may do: someone who may manage members and roles, else someone who may invite people, else the longest-standing member (longest-standing first within each); they get a note. A club with **nobody else** in it is deleted. |
| `layouts`, `modules`, `custom_parts`, `venue_library`, `rolling_stock`, `catalog_items`, personal `catalog_collections` they own alone | deleted (with their background pictures and data downloads on disk). Copies other people added from the catalog are theirs and stay. |
| Club things they made | stay with the club: `created_by` moves to a club admin, chosen the same way (it must name an account), `deleted_author_id` keeps the credit "Builder #…". A club collection they curate moves to them too. |
| `layout_collaborators`, `module_collaborators`, `custom_part_collaborators` | deleted: they leave share lists. Their edits to other people's layouts stay. |
| `module_club_shares`, `module_share_parts` | deleted with their modules and parts; a share of someone else's module that they made (`shared_by`) stays, with `shared_by` empty |
| `club_partner_requests`, `club_partners`, `module_club_offers` | kept with the clubs; `requested_by`, `accepted_by`, `offered_by` and `decided_by` become empty |
| Invites and transfers they sent, or addressed to their email | deleted |
| `warnings` to them | deleted; warnings they sent keep `issued_by` empty |
| `notifications` | theirs are deleted; other people's that name them as who did it (`actor_user_id`, "Ann asked to join") are deleted too, since the words carry their name; `outcome_by` becomes empty |
| `usage_daily`, `limit_overrides` about them | deleted |
| `audit_events` | kept, pseudonymised: their rows get `actor_label` "Deleted user #abc123" and `user_id` empty; their email is replaced by "(erased)" in every payload, and their name in their own rows |
| `erasures` | a new row: kind, the pseudonym, how (self / admin / request), when, and counts only |

The last site admin can never be deleted.

## Privacy requests and restriction

Admin › Privacy requests logs requests that arrive by email, letter or in
person (access, erasure, rectification, restriction, objection, other),
each due a month after it arrived by default (`requestDueDays`). Overdue
and nearly-due ones (within 7 days) show a badge on the Admin menu entry
and a card on the dashboard. One-click answers, all audit-logged
(`privacy_request`) and kept in the request's history:

- **Export their data**: the same zip as "Download my data", for the admin to download and send.
- **Restrict**: `users.restricted_at`. The account is read only (every change refused with `403 account_restricted`, except signing in and out, reading notices, and downloading or deleting its own data), its live editing is read only, and what it owns alone is frozen for everyone (its role caps at viewer). Lifting it undoes all of that.
- **Erase now**: the erasure above, with no waiting time, after typing the account's email.

## Keeping data no longer than needed

Admin › Settings › Privacy, all adjustable, each forced by its env var
when set. The hourly privacy clean-up (`privacy/retention.ts`) applies them:

| Setting | Default | What goes |
|---|---|---|
| `exportKeepDays` | 7 days | data downloads (row and file) |
| `deletionGraceDays` | 14 days (7 to 30) | accounts waiting to be deleted are erased |
| `requestDueDays` | 30 days | (when a logged request is due) |
| `auditPersonalDays` | 365 days | email addresses, and any `ip` / `userAgent` field, in older audit payloads |
| `expiredSignInDays` | 30 days | expired sessions, revoked or expired desktop sign-ins, device codes, email confirmation links, unaccepted invites and offers |
| `recordsKeepDays` | 1095 days | erasure records, and closed privacy requests |
| always | | background pictures whose layout is gone |

`usage_daily` and `daily_stats` keep their own sweeps (`USAGE_RETENTION_DAYS`,
`ROLLUP_RETENTION_DAYS`). Backups keep 7 daily, 3 weekly and 12 monthly
copies; an erased account stays in older backups until they rotate out.

## Who sees email addresses

Display names never show an address (`publicName`). On a layout's,
module's or part's share list, addresses show only to the person
themselves, the owners (who manage sharing) and site admins; pending
invites (addresses only) show only to owners. Club member lists already
showed addresses only to the people whose roles may invite people or manage members.

## The privacy page

`/privacy` shows the notice an admin writes (markdown, Admin › Settings ›
Privacy) and the privacy contact (an email or web address;
`PRIVACY_CONTACT` forces it), with links to download your data and delete
your account. It is linked at the bottom of Home, on the sign-in page,
under Help in the menu, and on sign-up. The dashboard nudges while the
notice or contact is empty.

## Deleting a club

A club's admins delete it from its Settings; a site admin from Admin ›
Clubs. Before deleting, the admin can download the club's data (the same
zip format, about the club: members with their emails, invites, things,
collections, notices and its audit log; club admins only) and move all its
layouts or modules to a member or another club.

The confirmation lists what goes and asks what happens to anything the
club published in the public catalog: hand it to a member (the default;
they become its owner and it stays up) or take it down. Copies people
already added are theirs either way. Then the club's name is typed.

The club then **waits** (the same `deletionGraceDays` as accounts):

- it's hidden at once: its memberships move into `orgs.deletion_plan`
  (with whether it was listed and the catalog choice), so lists, pages,
  share links and access checks stop showing it; live editors close;
- every member gets a notice saying who deleted it, when it goes for good,
  and that its admins or a site admin can restore it;
- **Restore** (Clubs › Being deleted, or Admin › Clubs) puts the
  memberships back as they were, with each member's roles. If none of its
  admins is still here, one member becomes its admin, chosen as for a
  deleted account's club (above).

After the wait (or a site admin's **Erase now**, behind the typed name)
the catalog choice is applied and the club goes with everything it owns
(`layouts`, `modules`, `custom_parts`, `venue_library`, `rolling_stock`, members-only
collections, invites, join requests, notices), its background pictures and
club data downloads, leaving an `erasures` row ("Deleted club #…", counts).
`orgs.deleted_by` holds the id of whoever deleted it, without a foreign key.
