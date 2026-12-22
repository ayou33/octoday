import { tr } from '../i18n/index.ts'
import { Info } from 'lucide-react'
import { ExternalLink, SectionHeading } from '../components/ui.tsx'
import '../styles/about.css'

const appVersion = '0.1.0'

export function AboutView() {
  return <>
    <SectionHeading title={tr('common.about')} description={tr('about.productVersionAndFontLicenses')} />
    <div className="about-layout">
      <section className="panel about-card" aria-labelledby="about-product-title">
        <div className="about-card-head">
          <div className="section-icon"><Info size={20} aria-hidden="true" /></div>
          <div>
            <h2 id="about-product-title">OctoDay</h2>
            <p className="about-version">{tr('about.version')} {appVersion}</p>
          </div>
        </div>
        <p className="about-lead">{tr('about.aLocalKnowledgeBaseAndAgent')}</p>
        <ul className="about-points">
          <li>{tr('about.productPrinciple')}</li>
          <li>{tr('about.byDefaultTheServiceListensOnly')} <code>127.0.0.1:4317</code>{tr('about.dataAndPreferencesStayOnThis')}</li>
          <li>{tr('about.seeHelpForFeaturesAndThe')}</li>
        </ul>
      </section>

      <section className="panel about-card" aria-labelledby="about-fonts-title">
        <h2 id="about-fonts-title">{tr('about.interfaceFonts')}</h2>
        <p>{tr('about.theInterfaceUses')} <strong>HarmonyOS Sans</strong>{tr('about.huaweiDeviceCoLtdUnderThe')}</p>
        <ul className="about-points">
          <li>{tr('about.fontLoading')}</li>
          <li>{tr('about.codeLogsAndIdentifiersUseSystem')}</li>
          <li>{tr('about.licenseFile')} <ExternalLink href="/fonts/LICENSE-HarmonyOS-Sans.txt">fonts/LICENSE-HarmonyOS-Sans.txt</ExternalLink>。</li>
        </ul>
      </section>
    </div>
  </>
}
