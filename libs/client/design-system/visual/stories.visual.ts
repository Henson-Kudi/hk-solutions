import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Every story, in each of the three looks every component must hold up
 * in. A change that alters one fails here until its images are updated
 * (`pnpm visual:update`) in the same PR, so the reviewer sees both.
 */
const INDEX = resolve(
  import.meta.dirname,
  '../../../../dist/storybook/client-design-system/index.json',
);
const stories = Object.values(
  JSON.parse(readFileSync(INDEX, 'utf8')).entries as Record<
    string,
    { id: string; type: string; tags?: string[] }
  >,
)
  // A story tagged "interactive" opens something in its play function, which
  // the screenshot does not wait for: it is looked at in Storybook instead.
  .filter(
    ({ type, tags }) => type === 'story' && !tags?.includes('interactive'),
  );

const LOOKS = [
  { name: 'light', locale: 'en', theme: 'light' },
  { name: 'dark', locale: 'en', theme: 'dark' },
  { name: 'rtl', locale: 'ar-AE', theme: 'light' },
] as const;

test('finds the stories to check', () => {
  expect(stories.length).toBeGreaterThan(0);
});

for (const story of stories) {
  for (const look of LOOKS) {
    test(`${story.id}, ${look.name}`, async ({ page }) => {
      // A story tagged "wide" is a desktop screen: the app frame.
      if (story.tags?.includes('wide'))
        await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(
        `/iframe.html?id=${story.id}&viewMode=story&globals=locale:${look.locale};theme:${look.theme}`,
      );
      await page.locator('#storybook-root > *').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await expect(page).toHaveScreenshot(`${story.id}--${look.name}.png`, {
        fullPage: true,
      });
    });
  }
}
