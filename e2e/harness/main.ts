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

// ?c=<composant> (défaut RouteBuilder) et ?props=<json> ; ?route=<id> reste un raccourci.
const island = document.getElementById('island')!
const component = q.get('c') || 'RouteBuilder'
island.dataset.vueComponent = component
const route = q.get('route')
const props = q.get('props') ? JSON.parse(q.get('props')!) : route ? { routeId: route } : null
if (props) island.dataset.vueProps = JSON.stringify(props)
// Le créateur occupe tout l'écran ; les autres pages sont dans le conteneur standard du layout.
const main = document.querySelector('main')!
main.className = component === 'RouteBuilder' ? 'container-fluid route-builder-container' : 'container py-3'

setupI18n().then(() => mountVueIslands())
