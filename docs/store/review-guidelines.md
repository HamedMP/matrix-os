# Matrix Store review guidelines (draft)

Status: draft for Hamed's review (spec 2786 Q3). Reviewers cite these rule ids when they reject a
version or ask for changes; the creator sees the rule id, its text and a "Now → Change to" pair.

Every listing gets automated checks (manifest, runtime, secret rescan, declared versus detected
capabilities, remote-code heuristics, size). Public apps also get a human review on first publish,
and any version that adds permissions or integrations goes back to review.

## 1. Safety
- **1.1 No secrets.** The app ships no keys, tokens, passwords or connection strings. Call the
  service through a Matrix integration (`window.MatrixOS.service(...)`), so each installer connects
  their own account, or leave the file that holds the key out. A per-installer secret store is
  planned, not available yet.
- **1.2 No remote code.** The app does not download and run code (`eval`, `new Function` on fetched
  text, injected scripts).
- **1.3 No hidden network use.** External hosts the app calls are listed in its description.

## 2. Privacy
- **2.1 Ask only for the data the app needs.** Every integration and action is used by a feature the
  listing describes. Remove the rest.
- **2.2 Nothing personal from the creator.** No names, emails, phone numbers, addresses, photos or
  file paths from the creator's own data. Use example data.
- **2.3 Data stays with the installer.** The app keeps its data in the installer's Matrix database and
  does not send it elsewhere without saying so in the listing.

## 3. Honest listings
- **3.1 The listing matches the app.** Name, description and screenshots show what the app does.
- **3.2 Limited mode is explained.** Every optional integration has a "Without it" line that says
  what stops working.

## 4. Quality
- **4.1 It opens and works** on Web Desktop, Web Canvas and Electron Desktop with example data.
- **4.2 Empty states** say what to do next; errors never show raw server text.

## Process
- Target: a decision within 1 business day. A review older than 2 business days shows "Taking longer
  than usual" to the creator.
- Appeals: one text field (up to 1,000 characters) per rejected version; a different reviewer answers.
