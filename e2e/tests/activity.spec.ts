import { test, expect, openActivity } from './fixtures'

// Page d'analyse d'une activité (stats, carte, graphiques). Captures pleine page :
// sur téléphone tout s'empile, et c'est la hauteur totale qu'on surveille.

test('analyse d\'une activité', async ({ page, errors }) => {
  await openActivity(page)
  await expect(page).toHaveScreenshot('activite.png', { fullPage: true })
  expect(errors).toEqual([])
})

test('thème sombre', async ({ page }) => {
  await openActivity(page, { theme: 'dark' })
  await expect(page).toHaveScreenshot('activite-sombre.png', { fullPage: true })
})

test('interface en anglais', async ({ page }) => {
  await openActivity(page, { lang: 'en' })
  await expect(page).toHaveScreenshot('activite-anglais.png', { fullPage: true })
})

for (const [onglet, fichier] of [['Statistiques', 'onglet-stats.png'], ['Zones d\'intensité', 'onglet-zones.png']] as const) {
  test(`onglet ${onglet}`, async ({ page, errors }) => {
    await openActivity(page)
    await page.getByRole('button', { name: onglet }).click()
    // Attend le contenu : sans lui la capture pourrait figer le « Calcul des zones… ».
    if (fichier === 'onglet-zones.png') await page.locator('.zone-advice').first().waitFor()
    await page.waitForTimeout(1200)
    // Le clic fait défiler la page : sans retour en haut, la navbar fixe tombe au milieu de la capture.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await expect(page).toHaveScreenshot(fichier, { fullPage: true })
    expect(errors).toEqual([])
  })
}
