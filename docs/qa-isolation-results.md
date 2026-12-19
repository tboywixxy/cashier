# QA isolation: review of supplied results

The owner supplied read-only results for the confirmed QA records. Each of the six references matched exactly one transfer in company aea95b66-ee54-4d2b-a30f-48a8d9f82eb0, with the expected date and amount and a confirmed response. Both identified 22 December QA shifts matched cashier ty and device point 1.

The four 20 December transfer IDs match the earlier preview document. The 22 December funding is 6c1d1598-a2dd-45b5-88e3-f2631e703d3d and allocation is d9861c6a-7e3d-4f0d-91c3-0cb3bf794c2f; both have existing reconciliation exclusions. The 20 December confirmed QA transfers net to zero for the confirmer; the 22 December pair nets to +3. The simulated confirmer operational balance falls from 9 to 6, and reconciliation remains 6. This does not establish cashier balances.

The two 20 December QA allocations belong to shift 92fc1690-74ae-4703-a2ba-da51b1c9445f, which contains other allocations not confirmed as QA. Its Naira opening is 44, recorded actual closing is 75, and reported activity is 5. The confirmed QA morning shift opens at 75, records expected 80 and actual 79, and the QA night shift carries 79 forward. An actual closing is an observation, not a derived ledger entry: the preview does not establish whether 75 includes synthetic values. Do not automatically subtract test allocations from it or carry a simulated closing into the next live shift. Establish a verified live opening balance and test the handover policy before enabling operations.

No linked corrections or candidate snapshots appeared in the returned preview. This covers only the relationships queried; it does not classify other records as QA. Production state may have changed since the preview. No production rows have been changed by this review.
