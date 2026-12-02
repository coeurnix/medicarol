# MediCarol: Your Medicare Guide

**A free, open-source AI assistant that helps people in Oregon understand their Medicare choices, in English or
Spanish, by typing or by talking.**

> **Status (December 2026): testing.** MediCarol is being tested with Medicare counselors and people with Medicare
> before any public launch. It is not yet a public service. The work that remains before launch is listed openly in
> the [launch checklist](docs/LAUNCH_CHECKLIST.md).

## Why it exists

Medicare decisions are hard and they come back every year. During Open Enrollment, people compare dozens of
plans that differ in premiums, drug costs, doctor networks and rules, and many people who qualify for help paying
their costs never apply. Free, unbiased counseling exists. In Oregon it is SHIBA (Senior Health Insurance Benefits
Assistance), but trained counselors have limited hours and the busiest weeks are the same for everyone.

MediCarol gives people a patient, always-available guide for the questions they can answer themselves, and sends
them to SHIBA's counselors when a person should take over. It also gives counselors a quick reference while
they help a client.

## What it does

People talk or type with **Carol**, an AI assistant. Carol always says she is an AI, not a person.

**For people with Medicare and their families**
- Explains Medicare in plain language: the parts of Medicare, enrollment deadlines and penalties, Medigap, and how
  Medicare works with other coverage such as employer plans or the Oregon Health Plan (Medicaid).
- Lists the 2027 Medicare Advantage and drug plans available in the person's county and compares them. She doesn't
  pick one for the person.
- Checks whether the person's medicines are covered by a plan and estimates their yearly drug costs.
- Checks whether a doctor is listed in a plan's network, for plans whose insurers publish a public directory.
- Screens for programs that help pay Medicare costs (Extra Help and the Medicare Savings Programs) and explains how
  to apply.
- Explains confusing letters, such as a plan ending or a coverage denial, and how to appeal.
- Gives the phone numbers to call next, especially Oregon SHIBA's free counseling line.

**For counselors** (SHIBA volunteers, social workers, others who help people with Medicare)
- A "counselor mode" chosen at the start: Carol talks with the counselor as a colleague about a client, with the
  rules, deadlines and documents to check, and keeps nothing about the client after the page closes.

**Ways to use it**
- On a phone, tablet or computer, with no app to install and no account.
- By typing, or by talking out loud with Carol answering in her own voice.
- In English or Spanish, with adjustable text size and answers that can be read aloud.
- A person can print, download or email themselves a copy of the conversation, with links to the sources.

## What it does not do

- It does not sell insurance, enroll anyone, take commissions or show advertising. It has no commercial
  relationship with any insurance company.
- It does not tell people which plan to choose. It explains the options, and the decision stays with the person.
- It does not give medical, legal or tax advice.
- It does not replace SHIBA counselors. It refers people to them.
- It is not connected with or endorsed by the U.S. government, the Centers for Medicare & Medicaid Services (CMS),
  or Oregon SHIBA.

## Why its answers can be trusted, and where the limits are

Carol is designed so that her facts come from official sources rather than from the AI's memory:

- **Official sources only.** Before anyone asks a question, MediCarol collects Medicare information from CMS,
  Medicare.gov, Oregon SHIBA, the Oregon Health Authority, Oregon rules, the National Library of Medicine and the
  national provider registry. Carol answers from that collection, not from the open internet, and every answer lists
  its sources with links.
- **Calculations are done by ordinary, tested software,** not by the AI. This covers plan lists, drug cost estimates
  and eligibility screening.
- **Key rules are written down by people.** A list of must-cover statements (for example, enrollment deadlines and
  penalties), each tied to an official source in English and Spanish, is checked against every answer. Missing points
  are added automatically.
- **Measured, not assumed.** Carol is tested against realistic made-up situations, such as a person with Medicare
  and Medicaid, someone still working at 65, a rural rancher, Spanish speakers, and a counselor asking about a
  client. Each conversation is graded against expectations written in advance. In the latest run (December 2,
  2026), 95% of the required points were met across 14 situations, each run twice. A volunteer Medicare adviser is
  reviewing these cases and results. The full reports are in the repository.

Limits to know:
- Like any AI, Carol can make mistakes. She says so, and important decisions should be confirmed with the plan or
  with SHIBA.
- It covers Oregon only, for the 2026 and 2027 plan years.
- Network checks work for UnitedHealthcare, Humana and Devoted plans (44 of about 95 Oregon Medicare Advantage plans
  in 2027). For other plans, Carol gives the plan's directory link and phone number.
- Accessibility (screen readers, magnification) and the Spanish wording are still to be reviewed by specialists.

## Privacy

MediCarol was designed to collect as little as possible and to keep nothing it doesn't need.

- **No accounts and no records on MediCarol's servers.** What a person tells Carol, such as their ZIP code, medicines,
  doctors and a first name if they want to give one, is saved only on their own device, encrypted. They can see,
  correct or erase it at any time. On a shared computer, or in counselor mode, nothing is saved at all.
- **What does leave the device.** To answer, the question and the recent conversation are sent to OpenAI, the
  company that runs the AI models. MediCarol uses OpenAI's settings for not storing conversations and not using them
  for training. OpenAI may still keep data for a limited time to monitor abuse; an application for zero data
  retention is on the launch checklist. The app says this plainly to users.
- **Never asked for:** Medicare numbers, Social Security numbers or street addresses. Carol declines them if offered.
- **Emailed transcripts** are sent through Cloudflare and are not kept by MediCarol or in any mailbox.
- **No advertising, tracking or sale of information.** A bot check (Cloudflare Turnstile) protects the service
  without tracking people across sites.
- The server keeps only anonymous daily usage counts, for two weeks, to prevent abuse and control costs.

Details: [docs/PRIVACY.md](docs/PRIVACY.md). Legal review of the privacy notice is on the launch checklist.

## Cost, hosting and maintenance

- **Hosting:** Cloudflare's serverless platform, with no servers to manage. It handles the web app, the database of
  public Medicare data and email.
- **AI:** OpenAI's models, paid per use. Daily spending caps, for the whole service and for each visitor, keep costs
  predictable. When a cap is reached, Carol says so and gives SHIBA's phone number.
- **Yearly upkeep:** each fall, when CMS publishes the next year's plans and figures, a single command refreshes the
  data. It checks the new data before loading it and can undo a release. The yearly figures and must-cover statements
  are re-checked against SHIBA's new Oregon guide.
- **Operations:** a [runbook](docs/RUNBOOK.md) covers launch day and incidents, such as switching the AI or email
  off in seconds, lowering spending caps, or rolling back a change.

## Open source and governance

- **License:** GNU Affero General Public License (AGPL). Anyone may use, study, change and share MediCarol. Anyone
  who runs a changed version as a public service must also publish their changes. No single company can make it
  proprietary.
- **Readable by non-programmers:** Carol's counseling guidance, procedures and must-cover rules are plain documents
  in the [`counseling/`](counseling/) folder, so counselors and advisers can review and change what she says
  without reading code.
- **Decisions are recorded,** with their reasons and the alternatives considered, in
  [docs/DECISIONS.md](docs/DECISIONS.md).

## Bringing MediCarol to another state

Most of MediCarol's data comes from national CMS files, and the data pipeline selects the state with a single
setting. The work to adapt it is mostly about people and rules, not software:

- State-specific rules and programs (Medicaid, Medicare Savings Program limits, Medigap rules)
- Referrals to that state's SHIBA program (each state has a State Health Insurance Assistance Program, or SHIP)
- Review of the counseling guidance and test cases by local counselors

## Roadmap

1. **Now:** testing with Medicare counselors and people with Medicare. Volunteer adviser review of the answers and
   test cases.
2. **Before launch:** legal confirmations (including that free, impartial plan comparison needs no insurance
   license in Oregon), OpenAI data-retention terms, accessibility and Spanish reviews, a custom web address, and
   informing SHIBA. See the [launch checklist](docs/LAUNCH_CHECKLIST.md).
3. **Launch** for Oregon, then yearly updates each fall.

## Learn more

| Document | For |
|---|---|
| [Privacy design](docs/PRIVACY.md) | What data goes where, and the controls that enforce it |
| [Launch checklist](docs/LAUNCH_CHECKLIST.md) | What is done and what remains before public launch |
| [Decisions](docs/DECISIONS.md) | Why MediCarol works the way it does |
| [Evaluation](evals/README.md) | How answers are tested, and the test cases |
| [Data sources](docs/DATA_SOURCES.md) | Every source, how often it is refreshed, and its terms |
| [Counseling guidance](counseling/) | What Carol is told to do, in plain language |
| [Architecture](docs/ARCHITECTURE.md) | Technical design |
| [Development](docs/DEVELOPMENT.md) | Setup, commands, data pipeline, deployment |
| [Runbook](docs/RUNBOOK.md) | Launch day and incident response |

Questions or interest in taking part in testing: please
[open an issue](https://github.com/coeurnix/medicarol/issues).

## License

Code: [GNU Affero General Public License v3.0 or later](LICENSE). Data sources keep their own terms (see
[docs/DATA_SOURCES.md](docs/DATA_SOURCES.md)). This product uses publicly available data from the U.S. National
Library of Medicine (NLM), National Institutes of Health, Department of Health and Human Services; NLM is not
responsible for the product and does not endorse or recommend this or any other product.
