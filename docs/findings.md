# Findings of the attack team

We attack our own unreleased product, on test machines only. This is not a security review by outsiders, and doesn't replace one.

**Severity**, in plain words. _High_: something changes that nobody approved, or a secret or another customer's data gets out. _Medium_: it takes another mistake or an insider, or a person is misled. _Low_: annoying, or a detail worth knowing.

**State**: _open_, _fixed_ (with a test that failed before), _prevented_ (raised while the part was still being designed, now with a test), or _accepted_ (we live with it, and say so).

| #   | What                                                                                                        | Severity                                                                         | State                                                  |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 1   | Rules didn't protect some folders that decide what a server runs, such as the linker's and login scripts'   | Medium: it still took a rule or an approval, and an owner who opened that folder | Fixed, `attack-policy.test.ts`                         |
| 2   | A path could carry invisible or right-to-left characters and look like another one on the approver's screen | Medium                                                                           | Fixed: such paths are refused, `attack-policy.test.ts` |
