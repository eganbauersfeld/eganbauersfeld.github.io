// Renders resume/resume.html to the PDF the site links to. Run: node resume/build.cjs
const { chromium } = require('playwright');
const path = require('node:path');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto('file://' + path.join(__dirname, 'resume.html'));
  await page.pdf({ path: path.join(__dirname, '../public/docs/Egan-Bauersfeld-Resume.pdf'), format: 'Letter', preferCSSPageSize: true, printBackground: true });
  await browser.close();
})();
