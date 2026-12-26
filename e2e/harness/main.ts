import 'bootstrap'
import '../../app/javascript/entrypoints/application.scss'
import { setupI18n } from '../../app/javascript/i18n'
import { mountVueIslands } from '../../app/javascript/mountVueIslands'

// ?theme=dark|light, ?lang=fr|en, ?route=<id> (itinéraire à ouvrir, servi par la simulation d'API)
const q = new URLSearchParams(location.search)
document.documentElement.setAttribute('data-bs-theme', q.get('theme') === 'dark' ? 'dark' : 'light')
const lang = q.get('lang') === 'en' ? 'en' : 'fr'
document.documentElement.lang = lang
document.querySelector<HTMLMetaElement>('meta[name="i18n-locale"]')!.content = lang

const nav = document.querySelector<HTMLElement>('nav.navbar')!
document.documentElement.style.setProperty('--navbar-h', `${nav.offsetHeight}px`)

const island = document.getElementById('island')!
const route = q.get('route')
if (route) island.dataset.vueProps = JSON.stringify({ routeId: route })

setupI18n().then(() => mountVueIslands())
