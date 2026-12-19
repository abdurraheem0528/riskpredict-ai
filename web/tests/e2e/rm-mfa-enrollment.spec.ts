import { http, HttpResponse } from 'msw';
import { expect, test } from './fixtures';
import { API } from '../fixtures/data';

// This test deliberately exercises one rejected authenticator challenge.
test.use({ colorScheme: 'dark', viewport: { width: 1360, height: 900 }, allowConsole: [/^Failed to load resource: the server responded with a status of 400 \(Bad Request\)$/] });

test('authenticator setup checks the code, then shows only the server-issued one-time recovery codes', async ({ page, network }) => {
  const sampleKey = 'JBSWY3DPEHPK3PXP'; // fictional fixture only
  const sampleCodes = ['a'.repeat(24), 'b'.repeat(24)];
  const maps = 'https://tiles.openfreemap.org';
  network.use(
    http.get(`${maps}/planet`, () => HttpResponse.json({ tilejson: '3.0.0', tiles: [`${maps}/fixture/{z}/{x}/{y}.pbf`], minzoom: 3, maxzoom: 14 })),
    http.get(`${maps}/fixture/:z/:x/:y`, () => new HttpResponse(new Uint8Array(), { headers: { 'Content-Type': 'application/x-protobuf' } })),
    http.post(`${API}/v1/auth/mfa/setup`, () => HttpResponse.json({ secret: sampleKey, otpauth_uri: `otpauth://totp/RiskPredict:fictional?secret=${sampleKey}&issuer=RiskPredict`, enabled: false })),
    http.post(`${API}/v1/auth/mfa/verify`, async ({ request }) => {
      const body = await request.json() as { code: string; issue_recovery_codes: boolean };
      return body.code === '654321' && body.issue_recovery_codes ? HttpResponse.json({ enabled: true, recovery_codes: sampleCodes })
        : HttpResponse.json({ type: 'about:blank', title: 'Invalid code', code: 'invalid_mfa_code', detail: 'That code did not match. Wait for a new one and try again.' }, { status: 400 });
    }),
  );
  await page.goto('/dashboard');
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('menuitem', { name: /Two-factor auth/ }).click();
  const modal = page.getByRole('dialog', { name: 'Two-factor authentication' });
  await modal.getByRole('button', { name: 'Generate authenticator key' }).click();
  await expect(modal.getByLabel('Setup key')).toHaveValue(sampleKey);
  await expect(modal.locator('canvas')).toBeVisible();
  await modal.getByRole('button', { name: 'I added it' }).click();
  const code = modal.getByLabel('6-digit verification code');
  await expect(code).toBeFocused();
  await code.fill('111111');
  await modal.getByRole('button', { name: 'Verify and turn on' }).click();
  await expect(modal.getByRole('alert')).toContainText('That code did not match.');
  await code.fill('654321');
  await modal.getByRole('button', { name: 'Verify and turn on' }).click();
  await expect(modal.getByRole('list', { name: 'One-time recovery codes' }).getByRole('listitem')).toHaveText(sampleCodes);
  await expect(modal.getByLabel('Setup key')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'I saved them' }).click();
  await expect(modal.getByRole('list', { name: 'One-time recovery codes' })).toHaveCount(0);
  await expect(modal.getByRole('status')).toHaveText('Two-factor authentication is now enabled.');
  await modal.getByRole('button', { name: 'Done' }).click();
  await expect(modal).toHaveCount(0);
});
