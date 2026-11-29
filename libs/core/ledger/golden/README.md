# core/ledger/golden

Golden-file tests of the core reports (plan row 3.7): a made-up business in each country, on
its pack's real chart template and posting rules, through one quarter. Every report is rendered
as plain text and compared with the file in `src/lib/__golden__/`.

This lib holds tests and nothing else. Nothing imports it.

## Why it is a lib of its own

The tests need a real country pack and the ledger together. The boundary rules keep packs out of
every core layer (`layer:domain` and `layer:application` may use only the pack kernel), so no
existing core lib may import `@hk/country-packs/cm`. This lib is tagged `scope:core` and
`type:test`, with no layer: the `scope:core` rule lets it import core and the packs, and having
no layer means nothing else may depend on it through the layer rules.

## Reading and updating the files

Each file tells the story in `books.golden.spec.ts` in reports: trial balances, profit and loss,
a balance sheet and two account statements. Check the figures by hand once against that story.
After that, any change to a report shows as a change to its file.

When a change to a report is meant:

```sh
HK_UPDATE_GOLDEN=1 pnpm nx test core-ledger-golden
```

and review the difference in the files like code. Without the flag a missing or different file
fails the test.

Every business, contact, amount and rate in the story is invented. The tax lines are round
amounts, not the countries' rates.
