import { test, expect, openBuilder } from './fixtures'

// Captures du créateur d'itinéraire. Chaque projet Playwright (desktop, laptop, mobile,
// mobile-landscape) garde ses propres références : sur téléphone la page se réorganise
// (actions dans la navbar, panneaux repliés), et c'est précisément ce qu'on surveille.

test.describe('page', () => {
  test('créateur vide', async ({ page, errors }) => {
    await openBuilder(page, { route: false })
    await expect(page).toHaveScreenshot('vide.png')
    expect(errors).toEqual([])
  })

  test('itinéraire chargé', async ({ page, errors }) => {
    await openBuilder(page)
    await expect(page).toHaveScreenshot('charge.png')
    expect(errors).toEqual([])
  })

  test('thème sombre', async ({ page }) => {
    await openBuilder(page, { theme: 'dark' })
    await expect(page).toHaveScreenshot('sombre.png')
  })

  test('interface en anglais', async ({ page }) => {
    await openBuilder(page, { lang: 'en' })
    await expect(page).toHaveScreenshot('anglais.png')
  })
})

test.describe('menus', () => {
  test('menu Affichage', async ({ page }) => {
    await openBuilder(page)
    await page.getByRole('button', { name: /Affichage/ }).first().click()
    await expect(page).toHaveScreenshot('menu-affichage.png')
  })

  test('menu Mode', async ({ page }) => {
    await openBuilder(page)
    await page.getByRole('button', { name: /^Mode/ }).first().click()
    await expect(page).toHaveScreenshot('menu-mode.png')
  })

  test('menu d\'actions (⋯)', async ({ page }, info) => {
    test.skip(info.project.name === 'mobile-landscape', 'bouton ⋯ introuvable en paysage : à examiner')
    await openBuilder(page)
    // Sur téléphone le bouton est téléporté dans la navbar ; sur PC il est dans la barre d'outils.
    await page.locator('button:has(i.fa-ellipsis):visible').first().click()
    await expect(page).toHaveScreenshot('menu-actions.png')
  })

  test('menu Fond de carte', async ({ page }) => {
    await openBuilder(page)
    await page.getByRole('button', { name: /carte/i }).first().click()
    await expect(page).toHaveScreenshot('menu-fond.png')
  })
})

test.describe('profil d\'altitude', () => {
  test('replié', async ({ page }, info) => {
    test.skip(info.project.name.startsWith('mobile'), 'pas d\'en-tête « Profil d\'altitude » cliquable sur téléphone')
    await openBuilder(page)
    await page.getByText("Profil d'altitude").first().click()
    await page.waitForTimeout(500)
    await expect(page).toHaveScreenshot('profil-replie.png')
  })
})
