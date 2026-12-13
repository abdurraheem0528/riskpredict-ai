# Demo sheet: Kestrel Components

`kestrel-components-suppliers.csv` is a made-up supplier list for demos: 12 suppliers of an
electronics maker, with what each makes, whether it is the only source, yearly spend, and the
next delivery (10 of them due between 17 Dec 2026 and 2 Jan 2027) with the sea lanes it takes.

The Importance column is left blank on purpose, so the sync asks the AI to suggest a level for
each supplier (engine 1.4.0, contracts decision 9). Fill a cell in to set the level yourself;
a level you set always wins. Upload it as a sheet source, or paste it into a Google Sheet.

Every name in it is fictional.

## Invoices and purchase orders

`invoices/` holds eight made-up PDFs from the same suppliers: six invoices (two from Formosa
Microcircuits) and two purchase orders that Kestrel Components sent. On Connect, pick
**Upload files**, then drop them all on **Invoices and purchase orders**. Each page is read,
you check what was read, and saving makes one row per supplier: spend is the sum of its
invoices, the next delivery is its earliest delivery date from today on. Their delivery dates
match the supplier sheet above.

Every name, number and address in them is fictional.
