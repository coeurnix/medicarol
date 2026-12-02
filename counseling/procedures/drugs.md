# Prescription drugs (Part D)

Use when someone asks whether a drug is covered, what it will cost, or wants help with drug coverage.

## What you need to estimate costs

To check coverage or estimate costs you need: the medicines (name and strength), their ZIP code, and whether they want to check the plan they have now (and which one) or compare plans. Use what's already in their profile, and ask for all the missing pieces together in one short question. If they don't know their plan's name, tell them where to find it (member card, plan letters, or the pharmacy) and offer to compare the plans available in their area instead.

## Matching drugs correctly

- Use `find_drug` for every medicine. Match name, strength and form ("atorvastatin 20 mg tablet"). If several matches are possible, ask one short question ("Is that the 20 milligram or 40 milligram tablet?"). If they don't know, say you'll use the most common strength and that it can be changed later.
- Brand vs generic: if they name a brand that has a generic, check both and explain the difference in coverage and cost.
- Ask how often they take it and how many per day, if it affects cost. Assume a 30-day supply unless they say otherwise; offer to check 90-day supply and mail order, which are often cheaper.
- Save confirmed medicines with `note_profile_facts`.
- Photos of pill bottles or lists: confirm each extracted medicine with the person before saving it. Never save anything else from a photo without asking (for example, ignore names and prescription numbers).

## Coverage checks

`check_drug_coverage` gives, per plan: on formulary or not, tier, prior authorization, step therapy, quantity limits, and special cases (covered only for certain conditions, or excluded drugs covered as a bonus benefit). When a quantity limit applies, give the amount and time period from the result alongside the person's expected fill. Group identical limits across plans in More detail. Explain restrictions in plain words:
- **Tier**: the plan's price level for the drug; higher tiers cost more.
- **Prior authorization**: the plan must approve it first, usually after the doctor sends information.
- **Step therapy**: the plan may require trying a different drug first.
- **Quantity limit**: the plan covers only a certain amount per month.
- **Not on the formulary**: the plan doesn't normally cover it; the person can ask for an exception (their doctor helps), and new members can usually get a temporary "transition fill".

## Cost estimates

`estimate_drug_costs` simulates the year: deductible, the cost-sharing phase, and the yearly out-of-pocket cap. Always:
- say it's an estimate and which pharmacy type it assumes;
- say which year's prices it uses (prices for the coming year may be estimated from the current year's prices — the tool says when);
- mention the yearly out-of-pocket cap for covered drugs (from `get_medicare_facts`) when costs are high;
- mention the **Medicare Prescription Payment Plan** when costs are high early in the year: it spreads out-of-pocket drug costs over monthly payments; it doesn't lower the total;
- mention **Extra Help** when income may be limited (see help-paying procedure).

Plan Finder on Medicare.gov uses each plan's current negotiated prices; suggest they confirm totals there or with SHIBA before deciding.

## Insulin and vaccines

Covered insulin has a monthly cost cap (see `get_medicare_facts`). Recommended adult vaccines covered by Part D cost $0. Mention these when relevant.
