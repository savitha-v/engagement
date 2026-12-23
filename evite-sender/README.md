# Evite sender

A small program for Savitha's own computer. It sends the engagement evite, with
a message, on WhatsApp to the people on a contact list, one batch at a time,
from her own WhatsApp.

**The contact list never goes in this repository.** The sender keeps the list,
the log, and its link to WhatsApp in a folder on the computer (`Evite sender`
in the home folder), outside the code.

## How it works

It opens WhatsApp Web in its own Chrome window and, through the
[whatsapp-web.js](https://github.com/wwebjs/whatsapp-web.js) library, hands
WhatsApp a phone number, the picture, and the message directly. Nothing is
clicked or typed on the screen.

For each person it:

1. asks WhatsApp whether the number is on WhatsApp;
2. checks that the number WhatsApp has is the number on the list, and skips the person if not;
3. sends the evite picture with the message under it, and waits for WhatsApp to take it;
4. records the result.

Safeguards:

- **Test first.** A test goes to one to three numbers you type, and never counts as sent.
- **You see each batch before it goes.** The page lists the next 10 names and numbers and waits for your OK.
- **A slow, uneven pace.** 20 to 50 seconds between messages, and a pause between batches.
- **It stops on anything odd.** Any error ends the batch. Nothing is retried by itself.
- **Nobody gets it twice.** Everyone who has a result is remembered, even after the sender is closed.
- **A log you can open.** `send-log.csv` in the sender's folder opens in Excel. It lists every result: sent, not on WhatsApp, skipped, failed, or unsure.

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

## The sender's folder

`Evite sender` in the home folder (the page has an "Open my folder" button):

| File | What it is |
| --- | --- |
| `contacts.xlsx` or `contacts.csv` | The list in use. The newer of the two is read. |
| `message.txt` | The message. |
| `send-log.csv` | The log. Rewritten after every result. |
| `sender-memory.json` | Who has already been sent the evite. Do not delete it. |
| `settings.json` | The pace settings. |
| `whatsapp-link/` | The link between this computer and WhatsApp. Never share it. |
| `sender-trouble.txt` | Technical notes about anything that went wrong. |
| `evite.jpg` | Optional. A picture to send instead of `../evite/engagement-evite.jpg`. |

## Practice mode and tests

`npm run practice` starts the sender with a stand-in for WhatsApp, in a separate
folder (`Evite sender practice`). Nothing is sent to anyone. Numbers ending in
99, 98, 97, and 96 act out "not on WhatsApp", "different number", "could not
check", and "send did not finish".

`npm test` runs the checks for list reading, number handling, and batch sending.

If WhatsApp changes and the helper stops working, the launcher already fetches
the newest released helper at every start.
