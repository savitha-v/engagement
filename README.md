# Savitha & Naveen engagement website

Static site for the Nischitartham on April 11, 2027.

- `index.html`: the site. Settings (venue, RSVP date, Google Form IDs, vendors) are at the top of its script.
- `img/`: artwork. `img/evite-preview.jpg` is the picture that shows when the site link is pasted into WhatsApp or a text message.
- `evite/`: the latest evite, as an image (`engagement-evite.jpg`) and as a PDF whose RSVP block is a clickable link (`engagement-evite.pdf`).
- `evite-sender/`: a small program for Savitha's own computer that sends the evite on WhatsApp to a contact list, one batch at a time. It is not part of the site. See `evite-sender/README.md`.

This repository is public, and every file in it is served by the site. Keep contact lists, phone numbers, and anything else private out of it. The evite sender keeps its list, its log, and its link to WhatsApp in a folder on the computer, outside this repository.
