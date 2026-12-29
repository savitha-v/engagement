# Evite sender

A small program for Savitha's own computer. It sends the engagement evite, with
a message, on WhatsApp to the people on a contact list, one batch at a time,
from her own WhatsApp. Later it sends the reminders: to guests who said yes,
and to guests who have not replied.

**The contact list and the RSVP replies never go in this repository.** The
sender keeps the list, the replies, the log, and its link to WhatsApp in a
folder on the computer (`Evite sender` in the home folder), outside the code.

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

Step 3 on the page, "What to send", lists the evite and six reminders. Choose
one, and the message, the test, and the send button below it belong to that one.

| Reminder | Goes to | Starts out |
| --- | --- | --- |
| Three reminders to RSVP | Guests the sender sent the evite to, who have not replied | 14, 7, and 2 days before the last day to RSVP |
| Three reminders for guests who said yes | Guests whose latest reply is yes | 14, 7, and 2 days before the engagement |

Guests who declined get no reminders.

**Who has replied** comes from the RSVP sheet. On the day of a reminder,
download it (in Google Sheets: File, Download, Microsoft Excel) and choose that
file on the page. A reply belongs to a guest when the phone numbers match. A
reply from another phone is matched by name when exactly one guest has that
name; any other is listed on the page, where you can say whose it is. A
reminder is not sent from a replies file that was chosen more than 12 hours ago.

**The dates** are in `reminder-dates.txt` in the sender's folder, as lines such
as `YES_REMINDER_1 = March 28, 2027`. The page's "Change the dates" button
opens it. Change a date, save the file, and the page follows. A date that
cannot be read stops that reminder until it is fixed. A reminder can be sent
before its planned day, after one extra question. Reminders to RSVP switch off
after the last day to RSVP, and the others after the engagement.

**The messages.** Each reminder has its own message, which you can change on
the page. Besides `{name}`, a reminder can use `{event_date}` and `{rsvp_by}`
(from the dates file), and a reminder for guests who said yes can use `{party}`
("you and your 2 guests") and `{count}` ("2 adults and 1 child") from the
guest's own RSVP. The sender refuses to send a message that still has curly
brackets it cannot fill in, or a note in square brackets. Reminders to RSVP go
with the evite picture and the others go as plain messages, unless you change
that with the checkbox under the message.

## The sender's folder

`Evite sender` in the home folder (the page has an "Open my folder" button):

| File | What it is |
| --- | --- |
| `contacts.xlsx` or `contacts.csv` | The list in use. The newer of the two is read. |
| `replies.xlsx` or `replies.csv` | The RSVP replies in use, for the reminders. |
| `replies-info.json` | How old the replies file was when you chose it. |
| `reply-links.json` | Replies from another phone that you matched to a guest. |
| `reminder-dates.txt` | The engagement day, the last day to RSVP, and the day of each reminder. |
| `message.txt` | The message that goes with the evite. |
| `message-yes-1.txt` and so on | A reminder's message, once you have changed it. |
| `send-log.csv` | The log. Rewritten after every result. |
| `sender-memory.json` | Who has already been sent the evite and each reminder. Do not delete it. |
| `settings.json` | The pace settings. |
| `whatsapp-link/` | The link between this computer and WhatsApp. Never share it. |
| `sender-trouble.txt` | Technical notes about anything that went wrong. |
| `evite.jpg` | Optional. A picture to send instead of `../evite/engagement-evite.jpg`. |

## Practice mode and tests

`npm run practice` starts the sender with a stand-in for WhatsApp, in a separate
folder (`Evite sender practice`). Nothing is sent to anyone. Numbers ending in
99, 98, 97, and 96 act out "not on WhatsApp", "different number", "could not
check", and "send did not finish". To try a reminder's day ahead of time, start
practice mode with a pretend date, such as `EVITE_SENDER_TODAY=2027-03-14 npm run practice`.

`npm test` runs the checks for list reading, number handling, batch sending,
the dates, the replies, who gets which reminder, and a whole round in practice mode.

If WhatsApp changes and the helper stops working, the launcher already fetches
the newest released helper at every start.
