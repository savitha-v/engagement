# Evite sender

A small program for Savitha's own computer. It sends the engagement evite, with
a message, on WhatsApp to the people on a contact list, one batch at a time,
from her own WhatsApp. Later it sends the reminders: to guests who said yes,
and to guests who have not replied.

**The contact list and the RSVP replies never go in this repository.** The
sender keeps the list, the log, its link to WhatsApp, and its link to the RSVP
sheet in a folder on the computer (`Evite sender` in the home folder), outside
the code. The RSVP replies are fetched from the sheet when they are needed and
are not saved in any file.

## How it works

It opens WhatsApp Web in its own Chrome window and, through the
[whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js) library, hands
WhatsApp a phone number, the picture, and the message directly. Nothing is
clicked or typed on the screen.

For each person it:

1. asks WhatsApp whether the number is on WhatsApp;
2. checks that the number WhatsApp has is the number on the list, and skips the person if not;
3. sends the message (with the evite picture, when it has one), and waits for WhatsApp to take it;
4. records the result.

Safeguards:

- **Test first.** A test goes to one to three numbers you type, and never counts as sent.
- **You see each batch before it goes.** The page lists the next 10 names and numbers and waits for your OK.
- **A slow, uneven pace.** 20 to 50 seconds between messages, and a pause between batches.
- **It stops on anything odd.** Any error ends the batch. Nothing is retried by itself.
- **Nobody gets it twice.** Everyone who has a result is remembered, even after the sender is closed. The evite and each reminder keep their own record.
- **A log you can open.** `send-log.csv` in the sender's folder opens in Excel. It lists every result, and which message it was for: sent, not on WhatsApp, skipped, failed, or unsure.

WhatsApp does not allow automated messages from a personal account, and it can
restrict or ban a number that it believes is sending bulk messages. The slow
pace lowers that risk. It does not remove it.

## Using it on Windows

One time only: install [Node.js](https://nodejs.org/en/download) (the version marked LTS) and have Google Chrome.

1. Double-click **Send evites.bat**. The first start downloads the WhatsApp helper, which takes a minute or two.
2. Two windows open: the sender's page, and a separate Chrome window with WhatsApp.
3. The first time, link WhatsApp: on the phone, open WhatsApp, tap the three dots, **Linked devices**, **Link a device**, and point the phone at the code in the WhatsApp window.
4. On the sender's page, choose the list file (Excel `.xlsx` or `.csv`), or paste the list.
5. Check the message, send a test to yourself, then send the first batch.

The list needs a column of names and a column of phone numbers. A title row is
optional. A number without a `+` is read as a US number; numbers from other
countries need `+` and the country code, such as `+91 98765 43210`. In the
message, `{name}` becomes the person's name.

On a Mac or Linux computer, run `npm install` and then `npm start` in this folder.

## Reminders

Step 3 on the page, "What to send", lists the evite and four reminders. Choose
one, and the message, the test, and the send button below it belong to that one.

| Reminder | Goes to | Starts out |
| --- | --- | --- |
| Two reminders to RSVP | Guests the sender sent the evite to, who have not replied | March 16 and March 26, 2027 (12 and 2 days before the last day to RSVP) |
| Two reminders for guests who said yes | Guests whose latest reply is yes | March 28 and April 4, 2027 (14 and 7 days before the engagement) |

Guests who declined get no reminders.

**Who has replied** comes straight from the RSVP sheet, which stays private.
A script that belongs to the sheet (it is kept with the sheet, not in this
repository) is deployed as a web app, and the page's Connect box takes that web
app's link, once. From then on the sender gets the replies by itself: when it
opens, every ten minutes while its page is open, and again right before each
batch of a reminder, so a guest who has just replied is not reminded. If the
replies changed since a batch was shown, the page shows the new batch and asks
again.

The script answers only the first sender that connects. That sender proves
itself with a key that it makes on this computer and keeps in its folder; the
script stores only a fingerprint of it. The page is told neither the link nor
the key. The sender is given each reply's row, time, name, phone number,
answer, and party size, and nothing else from the sheet.

If the sheet cannot be reached, no reminder goes out from older replies, and
the page says why. The way around it is a downloaded copy of the sheet (in
Google Sheets: File, Download, Microsoft Excel), chosen on the page after the
trouble began and no more than 12 hours before the reminder goes out. A sender
with no sheet connected works from a downloaded copy alone, by the same
12-hour rule.

A reply belongs to a guest when the phone numbers match. A reply from another
phone is matched by name when exactly one guest has that name; any other is
listed on the page, where you can say whose it is.

When one RSVP is for two guests on the list (a couple listed as two guests),
the page's "Two guests who RSVP together" box takes the two of them. An RSVP
from either one then counts for both: neither gets another reminder to RSVP,
and after a yes both get the reminders for guests who said yes. A guest who
sends an RSVP of their own goes by their own.

**The dates** are in `reminder-dates.txt` in the sender's folder, as lines such
as `YES_REMINDER_1 = March 28, 2027`. The page's "Change the dates" button
opens it. Change a date, save the file, and the page follows. A date that
cannot be read stops that reminder until it is fixed. A reminder can be sent
before its planned day, after one extra question. Reminders to RSVP switch off
after the last day to RSVP, and the others after the engagement.

**The messages.** Each reminder has its own message, which you can change on
the page. Besides `{name}`, a reminder can use `{event_date}` and `{rsvp_by}`
(from the dates file), and a reminder for guests who said yes can use `{party}`
("you" for a guest who is coming alone, "you and your family" for a party of
two or more) and `{count}` ("2 adults and 1 child") from the guest's own RSVP.
The sender refuses to send a message that still has curly brackets it cannot
fill in, or a note in square brackets. Reminders to RSVP go with the evite
picture and the others go as plain messages, unless you change that with the
checkbox under the message. Once you have reworded a message, a link under it
("Use the wording that came with the sender") takes it back; your version is
put aside in a file ending in `.previous.txt`.

## Start fresh

The card at the bottom of the page empties the log and makes the sender forget
who was sent the evite and each reminder, so that everyone on the list is
waiting again. It is for the time before the real send: a new test starts from
nothing. The log and the memory from before are put away in `old-logs` in the
sender's folder, one folder for each time. Everything else stays: the list, the
messages, the dates, the pace, the matches and pairs, the link to WhatsApp, and
the link to the RSVP sheet.

After a fresh start the sender no longer knows who already has the evite, so
anyone sent to afterward can get it a second time. Once it has sent to more
than five people, the page asks for the words START FRESH to be typed first.

## The sender's folder

`Evite sender` in the home folder (the page has an "Open my folder" button):

| File | What it is |
| --- | --- |
| `contacts.xlsx` or `contacts.csv` | The list in use. The newer of the two is read. |
| `rsvp-sheet-link.json` | The link to the RSVP sheet and this computer's key for it. Never share it. |
| `replies.xlsx` or `replies.csv` | A downloaded copy of the RSVP replies, for when the sheet cannot be reached. |
| `replies-info.json` | How old that copy was when you chose it. |
| `reply-links.json` | Replies from another phone that you matched to a guest. |
| `rsvp-together.json` | The guests you said RSVP together. |
| `reminder-dates.txt` | The engagement day, the last day to RSVP, and the day of each reminder. |
| `message.txt` | The message that goes with the evite. |
| `message-yes-1.txt` and so on | A reminder's message, once you have changed it. |
| `send-log.csv` | The log. Rewritten after every result. |
| `sender-memory.json` | Who has already been sent the evite and each reminder. Do not delete it. |
| `old-logs/` | The log and the memory from before each "Start fresh". |
| `settings.json` | The pace settings. |
| `whatsapp-link/` | The link between this computer and WhatsApp. Never share it. |
| `sender-trouble.txt` | Technical notes about anything that went wrong. |
| `evite.jpg` | Optional. A picture to send instead of `../evite/engagement-evite.jpg`. |

## Practice mode and tests

`npm run practice` starts the sender with a stand-in for WhatsApp, in a separate
folder (`Evite sender practice`). Nothing is sent to anyone. Numbers ending in
99, 98, 97, and 96 act out "not on WhatsApp", "different number", "could not
check", and "send did not finish". To try a reminder's day ahead of time, start
practice mode with a pretend date, such as `EVITE_SENDER_TODAY=2027-03-16 npm run practice`.

Practice mode has a stand-in for the RSVP sheet too. Its made-up replies are
the rows of `practice-replies.csv` in the practice folder, and it answers the
way the real web app does. Practice mode takes no other link, so it can never
reach the real sheet.

`npm test` runs the checks for list reading, number handling, batch sending,
the dates, the replies, the link to the RSVP sheet, who gets which reminder,
and whole rounds in practice mode.

If WhatsApp changes and the helper stops working, the launcher already fetches
the newest released helper at every start.
