import { Info } from 'lucide-react'
import { SectionHeading } from '../components/ui.tsx'
import '../styles/about.css'

const appVersion = '0.1.0'

export function AboutView() {
  return <>
    <SectionHeading title="关于" description="产品说明、版本与界面字体许可。" />
    <div className="about-layout">
      <section className="panel about-card" aria-labelledby="about-product-title">
        <div className="about-card-head">
          <div className="section-icon"><Info size={20} aria-hidden="true" /></div>
          <div>
            <h2 id="about-product-title">OctoDay</h2>
            <p className="about-version">版本 {appVersion}</p>
          </div>
        </div>
        <p className="about-lead">本机项目知识库和 Agent 工作台。登记项目目录，维护项目与迭代背景和要素，再通过本机 Agent 或厂商 API 执行任务，回看运行记录并继续修改。</p>
        <ul className="about-points">
          <li>执行器负责执行；OctoDay 负责让执行目标可确认、执行过程可理解、执行结果可利用、后续操作可衔接。</li>
          <li>默认只监听 <code>127.0.0.1:4317</code>，数据和偏好保存在本机。</li>
          <li>功能说明见侧栏「帮助」；运行与配置细节见仓库文档。</li>
        </ul>
      </section>

      <section className="panel about-card" aria-labelledby="about-fonts-title">
        <h2 id="about-fonts-title">界面字体</h2>
        <p>界面正文使用 <strong>HarmonyOS Sans</strong>（© Huawei Device Co., Ltd.），依照 HarmonyOS Sans Fonts License Agreement 使用。</p>
        <ul className="about-points">
          <li>字体以 woff2 分片随包提供，浏览器按页面实际用到的字符加载对应分片；未覆盖的字符回退到系统字体。</li>
          <li>代码、日志和等宽标识继续使用系统等宽字体（优先 Consolas，其次 JetBrains Mono、Cascadia Mono 等）。</li>
          <li>许可原文保存在 <a href="/fonts/LICENSE-HarmonyOS-Sans.txt" target="_blank" rel="noreferrer">fonts/LICENSE-HarmonyOS-Sans.txt</a>。</li>
        </ul>
      </section>
    </div>
  </>
}
