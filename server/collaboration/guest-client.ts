import zh from '../../src/i18n/zh-CN/guest.ts'
import en from '../../src/i18n/en/guest.ts'

export const guestJs = `const zh = ${JSON.stringify(zh)}, en = ${JSON.stringify(en)};\n` + String.raw`(function () {
  const t = navigator.language.toLowerCase().startsWith('zh') ? zh : en
  document.documentElement.lang = t===zh?'zh-CN':'en'
  document.title=t.title
  const root=document.getElementById('app')
  const themeMedia=window.matchMedia?window.matchMedia('(prefers-color-scheme: dark)'):null
  let repaintTheme=()=>{}
  function activeTheme(){
    const explicit=document.documentElement.dataset.theme
    if(explicit==='light'||explicit==='dark')return explicit
    return themeMedia?.matches?'dark':'light'
  }
  function setTheme(theme){
    document.documentElement.dataset.theme=theme
    try{localStorage.setItem('octoday-collab-theme',theme)}catch{}
  }
  function add(parent,tag,text,className) {
    const n=document.createElement(tag)
    if(text!=null) n.textContent=text
    if(className) n.className=className
    parent.append(n)
    return n
  }
  function button(parent,label,fn,className='btn') {
    const b=add(parent,'button',label,className)
    b.type='button'
    b.onclick=async()=>{ b.disabled=true; try{await fn()}catch(e){reportError(e.message)}finally{b.disabled=false} }
    return b
  }
  let errorSeq=0
  function reportError(message) {
    for(const old of document.querySelectorAll('dialog.error-dialog')){old.close();old.remove()}
    const n=++errorSeq
    const dialog=document.createElement('dialog')
    dialog.className='confirm-dialog error-dialog'
    dialog.setAttribute('role','alertdialog')
    dialog.setAttribute('aria-labelledby','guest-error-title-'+n)
    dialog.setAttribute('aria-describedby','guest-error-message-'+n)
    const card=add(dialog,'div',null,'card')
    const heading=add(card,'h2',t.errorTitle)
    heading.id='guest-error-title-'+n
    const body=add(card,'p',message)
    body.id='guest-error-message-'+n
    const actions=add(card,'div',null,'actions end')
    const close=add(actions,'button',t.closeAction,'btn primary')
    close.type='button'
    close.onclick=()=>dialog.close()
    dialog.onclose=()=>dialog.remove()
    document.body.append(dialog)
    dialog.showModal()
    close.focus()
  }
  let selectSeq=0
  function field(parent,label,tag='input') {
    if(tag==='select'){
      const container=add(parent,'div',null,'field')
      const title=add(container,'span',label)
      title.id='guest-select-label-'+(++selectSeq)
      const n=add(container,'select')
      n.setAttribute('data-labelledby',title.id)
      return n
    }
    const container=add(parent,'label',null,'field')
    add(container,'span',label)
    const n=add(container,tag)
    if(tag==='textarea') n.rows=3
    return n
  }
  function upgradeSelect(select) {
    if(select.dataset.enhanced) return select
    select.dataset.enhanced='true'
    const wrap=document.createElement('span')
    wrap.className=('cselect '+(select.className||'')).trim()
    select.parentNode.insertBefore(wrap,select)
    wrap.append(select)
    select.className='cselect-native'
    select.setAttribute('aria-hidden','true')
    select.tabIndex=-1
    const trigger=document.createElement('button')
    trigger.type='button'
    trigger.className='cselect-trigger'
    trigger.setAttribute('role','combobox')
    trigger.setAttribute('aria-haspopup','listbox')
    trigger.setAttribute('aria-expanded','false')
    const labelId=select.getAttribute('data-labelledby')
    const ariaLabel=select.getAttribute('aria-label')
    if(labelId) trigger.setAttribute('aria-labelledby',labelId)
    else if(ariaLabel){ trigger.setAttribute('aria-label',ariaLabel); select.removeAttribute('aria-label') }
    select.removeAttribute('data-labelledby')
    const valueEl=document.createElement('span')
    valueEl.className='cselect-value'
    trigger.append(valueEl)
    const menu=document.createElement('div')
    menu.className='cselect-menu'
    menu.setAttribute('popover','manual')
    menu.setAttribute('role','listbox')
    wrap.append(trigger,menu)
    let opened=false,active=-1
    function build(){
      menu.replaceChildren()
      let index=0
      for(const child of select.children){
        const group=child.tagName==='OPTGROUP'?child:null
        const options=group?[...group.children].filter(o=>o.tagName==='OPTION'):child.tagName==='OPTION'?[child]:[]
        if(!options.length) continue
        const box=document.createElement('div')
        box.className='cselect-group'
        if(group){ const label=document.createElement('div'); label.className='cselect-group-label'; label.textContent=group.label; box.append(label) }
        for(const option of options){
          const b=document.createElement('button')
          b.type='button'; b.className='cselect-option'; b.setAttribute('role','option'); b.dataset.value=option.value
          b.textContent=option.text
          const current=option.value===select.value
          b.setAttribute('aria-selected',String(current))
          if(current) b.classList.add('is-selected')
          if(option.disabled){ b.disabled=true; b.setAttribute('aria-disabled','true') }
          const optionIndex=index++
          if(optionIndex===active) b.classList.add('is-active')
          b.onmousedown=e=>e.preventDefault()
          b.onmouseenter=()=>{ if(!option.disabled){ active=optionIndex; refreshActive() } }
          b.onclick=()=>{ if(option.disabled)return; const next=option.value; if(select.value!==next){ select.value=next; select.dispatchEvent(new Event('change',{bubbles:true})) } close(); trigger.focus() }
          box.append(b)
        }
        menu.append(box)
      }
    }
    function refreshActive(){
      const nodes=[...menu.querySelectorAll('.cselect-option')]
      nodes.forEach((node,i)=>node.classList.toggle('is-active',i===active))
      if(nodes[active]) nodes[active].scrollIntoView({block:'nearest'})
    }
    function sync(){
      const selected=select.options[select.selectedIndex]
      valueEl.textContent=selected?selected.text:''
      trigger.disabled=select.disabled
      wrap.classList.toggle('is-disabled',select.disabled)
      if(select.disabled) close()
      if(opened) build()
    }
    function position(){
      const rect=trigger.getBoundingClientRect()
      const gap=4, inset=8, maxHeight=320
      menu.style.minWidth=rect.width+'px'
      menu.style.maxHeight=''
      const desired=menu.scrollHeight
      const below=window.innerHeight-rect.bottom-gap-inset
      const above=rect.top-gap-inset
      const up=below<Math.min(desired,200)&&above>below
      menu.style.maxHeight=Math.max(0,Math.min(maxHeight,up?above:below))+'px'
      const width=menu.offsetWidth, height=menu.offsetHeight
      menu.style.left=Math.max(inset,Math.min(rect.left,window.innerWidth-width-inset))+'px'
      const top=up?rect.top-gap-height:rect.bottom+gap
      menu.style.top=Math.max(inset,Math.min(top,window.innerHeight-inset-height))+'px'
    }
    function onOutside(event){ if(!wrap.contains(event.target)) close() }
    function onKey(event){ if(event.key==='Escape'){ event.preventDefault(); close(); trigger.focus() } }
    function close(){
      if(!opened) return
      opened=false
      if(menu.matches(':popover-open')) menu.hidePopover()
      trigger.setAttribute('aria-expanded','false')
      wrap.classList.remove('is-open')
      document.removeEventListener('pointerdown',onOutside,true)
      document.removeEventListener('keydown',onKey)
      window.removeEventListener('resize',position)
      window.removeEventListener('scroll',position,true)
    }
    function open(){
      if(opened||select.disabled) return
      build()
      opened=true
      active=select.selectedIndex
      trigger.setAttribute('aria-expanded','true')
      wrap.classList.add('is-open')
      if(!menu.matches(':popover-open')) menu.showPopover()
      refreshActive()
      position()
      document.addEventListener('pointerdown',onOutside,true)
      document.addEventListener('keydown',onKey)
      window.addEventListener('resize',position)
      window.addEventListener('scroll',position,true)
    }
    trigger.onclick=()=>{ if(opened) close(); else open() }
    trigger.onkeydown=event=>{
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault()
        if(!opened){ open(); return }
        const options=[...select.options]
        let next=active
        do { next+=event.key==='ArrowDown'?1:-1 } while(next>=0&&next<options.length&&options[next].disabled)
        if(next>=0&&next<options.length){ active=next; refreshActive() }
      } else if(event.key==='Enter'||event.key===' '){
        event.preventDefault()
        if(!opened) open()
        else { const option=select.options[active]; if(option&&!option.disabled){ const next=option.value; if(select.value!==next){ select.value=next; select.dispatchEvent(new Event('change',{bubbles:true})) } close(); trigger.focus() } }
      } else if(event.key==='Tab') close()
    }
    const valueDesc=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value')
    const disabledDesc=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'disabled')
    Object.defineProperty(select,'value',{ configurable:true, get(){ return valueDesc.get.call(this) }, set(v){ valueDesc.set.call(this,v); sync() } })
    Object.defineProperty(select,'disabled',{ configurable:true, get(){ return disabledDesc.get.call(this) }, set(v){ disabledDesc.set.call(this,v); sync() } })
    new MutationObserver(()=>{ if(opened) build(); sync() }).observe(select,{ childList:true, subtree:true })
    sync()
    return select
  }
  function check(parent,label) {
    const container=add(parent,'label',null,'check')
    const n=add(container,'input')
    n.type='checkbox'
    add(container,'span',label)
    return n
  }
  function uploadField(parent,label) {
    const container=add(parent,'label',null,'field files')
    const zone=add(container,'span',null,'file-drop')
    add(zone,'strong',label)
    const input=add(zone,'input')
    input.type='file'
    input.accept='image/png,image/jpeg,image/webp'
    input.multiple=true
    return input
  }
  let confirmSeq=0
  function confirmDialog(message) {
    return new Promise(resolve=>{
      const n=++confirmSeq
      const dialog=document.createElement('dialog')
      dialog.className='confirm-dialog'
      const opener=document.activeElement
      dialog.setAttribute('aria-labelledby','guest-confirm-title-'+n)
      dialog.setAttribute('aria-describedby','guest-confirm-desc-'+n)
      const card=add(dialog,'div',null,'card')
      const heading=add(card,'h2',t.confirmAction)
      heading.id='guest-confirm-title-'+n
      const body=add(card,'p',message)
      body.id='guest-confirm-desc-'+n
      const actions=add(card,'div',null,'actions end')
      let settled=false
      const finish=value=>{
        if(settled)return
        settled=true
        if(dialog.open)dialog.close()
        dialog.remove()
        setTimeout(()=>{if(opener&&opener.isConnected&&(!document.activeElement||document.activeElement===document.body))opener.focus({preventScroll:true})},0)
        resolve(value)
      }
      const cancel=add(actions,'button',t.cancelAction,'btn ghost sm')
      cancel.type='button';cancel.onclick=()=>finish(false)
      const ok=add(actions,'button',t.confirmAction,'btn primary sm')
      ok.type='button';ok.onclick=()=>finish(true)
      dialog.oncancel=event=>{event.preventDefault();finish(false)}
      dialog.onclose=()=>finish(false)
      document.body.append(dialog)
      dialog.showModal()
      cancel.focus()
    })
  }
  let identityId
  async function api(path,body) {
    const csrf=document.cookie.split('; ').find(x=>x.startsWith('__Host-octoday_collab_csrf='))?.split('=')[1]
    const headers=identityId ? {'X-Collab-Identity':identityId} : {}
    let res,data
    try {
      res=await fetch('/collab-api/'+path,body ? {method:'POST',headers:{...headers,'Content-Type':'application/json','X-Collab-CSRF':csrf||''},body:JSON.stringify(body)}:{headers})
      data=await res.json()
    } catch { throw Error(t.offline) }
    if(data.error==='identity_changed') throw Error(t.identityChanged)
    if(data.error==='configuration_changed')throw Error(t.stale)
    if(!res.ok) throw Object.assign(Error(t===zh && data.message || t.failed),{code:data.error})
    return data
  }
  const drafts=new Map()
  function guard(event){if(drafts.size){event.preventDefault();event.returnValue=true}}
  window.addEventListener('beforeunload',guard)
  window.addEventListener('pageshow',event=>{if(event.persisted){drafts.clear();location.reload()}})
  async function logout(){if(drafts.size&&!(await confirmDialog(t.discard)))return;await api('logout',{});drafts.clear();location.replace('/')}
  const phaseLabel=key=>t[key.replace(/_([a-z])/g,(_,c)=>c.toUpperCase())]
  function format(text,values){return text.replace(/{{(\w+)}}/g,(_,key)=>values[key]??'')}
  function when(ms){return new Date(ms).toLocaleString(document.documentElement.lang,{dateStyle:'medium',timeStyle:'short'})}
  function person(parent,name,label) {
    add(parent,'span',(name.trim()[0]||'?').toUpperCase(),'avatar').setAttribute('aria-hidden','true')
    const text=add(parent,'span',null,'who-text')
    add(text,'small',label,'muted')
    add(text,'strong',name,'who-name')
  }
  function themeIcon(parent,name) {
    const ns='http://www.w3.org/2000/svg'
    const svg=document.createElementNS(ns,'svg')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('width','17')
    svg.setAttribute('height','17')
    svg.setAttribute('fill','none')
    svg.setAttribute('stroke','currentColor')
    svg.setAttribute('stroke-width','1.8')
    svg.setAttribute('stroke-linecap','round')
    svg.setAttribute('stroke-linejoin','round')
    svg.setAttribute('aria-hidden','true')
    const path=document.createElementNS(ns,'path')
    path.setAttribute('d',name==='sun'
      ?'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41'
      :'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z')
    svg.append(path)
    parent.append(svg)
    return svg
  }
  function themeButton(parent) {
    const b=add(parent,'button',null,'btn ghost sm theme-toggle')
    b.type='button'
    const paint=()=>{
      const dark=activeTheme()==='dark'
      const label=dark?t.themeToLight:t.themeToDark
      b.replaceChildren()
      themeIcon(b,dark?'sun':'moon')
      b.setAttribute('aria-label',label)
      b.title=label
    }
    b.onclick=()=>{setTheme(activeTheme()==='dark'?'light':'dark');paint()}
    repaintTheme=paint
    paint()
    return b
  }
  themeMedia?.addEventListener?.('change',()=>repaintTheme())
  function shell(guest) {
    root.replaceChildren()
    const bar=add(add(root,'header',null,'bar'),'div',null,'bar-inner')
    const brand=add(bar,'span','OctoDay','brand')
    add(brand,'small',t.title)
    const actions=add(bar,'div',null,'bar-actions')
    themeButton(actions)
    if(guest) {
      const who=add(actions,'div',null,'who')
      person(who,guest.name,t.current)
      button(who,t.logout,logout,'btn ghost sm')
    }
    return add(root,'div',null,'page')
  }
  function empty(parent,text){return add(parent,'p',text,'card empty')}
  async function invite(token) {
    const path='invitation/'+encodeURIComponent(token)
    const p=await api(path)
    const card=add(shell(),'section',null,'card hero')
    const head=add(card,'div',null,'hero-head')
    add(head,'span',t.invited,'eyebrow')
    add(head,'h1',p.iteration.name)
    if(p.iteration.description) add(head,'p',p.iteration.description,'lead')
    if(p.kind==='recovery') {
      add(card,'p',t.recover,'notice')
      if(p.hasCurrentSession) button(add(card,'div',null,'actions'),t.logout,async()=>{await api('logout',{});location.reload()})
    }
    const redeem=async(action,name,temporary)=>{
      const result=await api(path+'/redeem',{action,name,temporary})
      history.replaceState(null,'','/')
      await app(result.iterationId)
    }
    function identity(){
      const form=add(card,'form',null,'stack')
      const name=p.kind==='invite'?field(form,t.name):null
      if(name){name.required=true;name.maxLength=150;name.autocomplete='nickname'}
      const temporary=check(form,t.temporary)
      const submit=add(add(form,'div',null,'actions end'),'button',t.confirm,'btn primary')
      form.onsubmit=async event=>{
        event.preventDefault()
        submit.disabled=true
        try{await redeem('new',name?.value,temporary.checked)}catch(e){reportError(e.message)}finally{submit.disabled=false}
      }
      name?.focus()
    }
    if(p.currentGuest){
      const current=add(card,'div',null,'stack')
      person(add(current,'div',null,'identity'),p.currentGuest.name,t.current)
      const box=add(current,'div',null,'actions end')
      button(box,t.otherGuest,()=>{current.remove();identity()})
      button(box,t.join,()=>redeem('continue'),'btn primary')
    }else identity()
  }
  function fileData(file) {
    return new Promise((resolve,reject)=>{
      const reader=new FileReader()
      reader.onload=()=>resolve({mimeType:file.type,data:reader.result.split(',')[1]})
      reader.onerror=()=>reject(reader.error)
      reader.readAsDataURL(file)
    })
  }
  function content(parent,data) {
    const box=add(parent,'div',null,'content')
    add(box,'h3',data.title)
    if(data.cleaned)add(box,'small',t.cleaned,'muted')
    add(box,'p',[data.description,data.expectedResult,...data.links].filter(Boolean).join('\n'),'body')
    if(!data.attachmentIds.length) return
    const shots=add(box,'div',null,'shots')
    for(const id of data.attachmentIds) {
      const link=add(shots,'a')
      link.href='/collab-api/attachments/'+encodeURIComponent(id)
      link.target='_blank'
      link.rel='noreferrer'
      const img=add(link,'img')
      img.src=link.href
      img.alt=t.images
    }
  }
  async function app(iterationId) {
    const s=await api('session')
    identityId=s.guest.id
    const page=shell(s.guest)
    if(!s.iterations.length) return empty(page,t.empty)
    const intro=add(page,'section',null,'card intro')
    const label=add(intro,'div',null,'intro-label')
    const iterationLabel=add(label,'span',t.iteration,'eyebrow')
    iterationLabel.id='guest-select-label-'+(++selectSeq)
    const select=add(label,'select',null,'iteration')
    select.setAttribute('data-labelledby',iterationLabel.id)
    if(s.iterations.length<2) select.classList.add('single')
    for(const it of s.iterations) add(select,'option',it.name).value=it.id
    if(iterationId) select.value=iterationId
    upgradeSelect(select)
    const description=add(intro,'p',null,'lead intro-description')
    const attention=add(page,'section',null,'requests')
    attention.hidden=true
    const toggle=button(page,t.newForm,()=>{editor.hidden=!editor.hidden;toggle.setAttribute('aria-expanded',String(!editor.hidden))},'btn sm new-request-toggle')
    toggle.hidden=true
    const editor=add(page,'section',null,'card editor')
    const requests=add(page,'section',null,'requests')
    const head=add(requests,'div',null,'list-head')
    const heading=add(head,'h2',t.mine)
    const count=add(heading,'span','0','badge')
    const tools=add(head,'div',null,'list-tools')
    const filter=add(tools,'select')
    filter.setAttribute('aria-label',t.mine)
    for(const option of ['allRequests','ongoing','ended'])add(filter,'option',t[option]).value=option
    upgradeSelect(filter)
    button(tools,t.refresh,()=>load(),'btn sm')
    let latest=[],signature='',initialized=false
    filter.onchange=()=>render(latest)
    const list=add(requests,'div',null,'list')
    const loadError=add(requests,'p',null,'error')
    loadError.setAttribute('role','alert')
    loadError.hidden=true
    let iteration=select.value,activeKey,sending=false,sequence=0
    const keyFor=r=>JSON.stringify([identityId,iteration,r?.id,r?.currentVersion])
    async function edit(r,source) {
      if(sending)return false
      const previous=editor.querySelector('input[type=file]')
      if(previous?.files.length){
        if(!(await confirmDialog(t.dropFiles)))return false
        previous.value=''
        previous.dispatchEvent(new Event('change',{bubbles:true}))
      }
      iteration=select.value
      const key=activeKey=keyFor(r)
      if(source){
        if(drafts.has(key)&&!(await confirmDialog(t.discardEdit)))return false
        drafts.set(key,{values:[source.type,source.title,source.description,source.expectedResult,source.links.join('\n')],previousId:source.id})
      }
      const draft=drafts.get(key)
      const previousId=draft?.previousId
      editor.hidden=false
      toggle.setAttribute('aria-expanded','true')
      editor.replaceChildren()
      editor.classList.toggle('editing',!!r)
      const top=add(editor,'div',null,'card-head')
      add(top,'h2',r?t.editRequest:t.newRequest)
      if(previousId)add(top,'small',t.previousRequest+' · '+(latest.find(item=>item.id===previousId)?.title||previousId))
      if(r) add(top,'span','v'+r.currentVersion,'badge')
      const form=add(editor,'form',null,'stack')
      const row=add(form,'div',null,'row')
      const type=field(row,t.type,'select')
      for(const key of ['requirement','defect','adjustment','material','other']) add(type,'option',t[key]).value=key
      type.value=r?.type||'requirement'
      upgradeSelect(type)
      const title=field(row,t.requestTitle)
      title.required=true; title.maxLength=150; title.value=r?.title||''
      const body=field(form,t.description,'textarea')
      body.required=true; body.rows=4; body.value=r?.description||''
      const more=add(form,'details',null,'more')
      add(more,'summary',t.more)
      const extra=add(more,'div',null,'stack')
      const expected=field(extra,t.expected,'textarea')
      expected.value=r?.expectedResult||''
      const links=field(extra,t.links,'textarea')
      links.value=r?.links.join('\n')||''
      more.open=!!(r?.expectedResult||r?.links.length)
      const keep=r?.attachmentIds.length?check(form,t.keep):null
      if(keep)keep.checked=true
      const files=uploadField(form,t.images)
      const error=add(form,'p',null,'error')
      error.setAttribute('role','alert');error.hidden=true
      const footer=add(form,'div',null,'form-footer')
      add(footer,'small',t.draftHint,'muted draft-hint')
      const actions=add(footer,'div',null,'actions end')
      if(r||previousId) button(actions,t.cancel,async()=>{if(!sending && (!drafts.has(key)||await confirmDialog(t.discardEdit))){drafts.delete(key);files.value='';await edit()}},'btn ghost')
      const submit=add(actions,'button',t.submit,'btn primary')
      let clientRequestId=draft?.clientRequestId||crypto.randomUUID()
      const fields=[type,title,body,expected,links]
      const snapshot=()=>({values:fields.map(n=>n.value),keep:keep?.checked,clientRequestId,previousId})
      const initial=JSON.stringify(snapshot())
      if(draft){
        fields.forEach((n,i)=>n.value=draft.values[i])
        if(keep)keep.checked=draft.keep
        more.open=!!(expected.value||links.value)
      }
      const remember=()=>{
        if(previousId||files.files.length||JSON.stringify(snapshot())!==initial)drafts.set(key,snapshot())
        else drafts.delete(key)
      }
      form.oninput=form.onchange=remember
      const path=r?'requests/'+r.id+'/version':'iterations/'+encodeURIComponent(select.value)+'/requests'
      form.onsubmit=async event=>{
        event.preventDefault()
        if(submit.disabled||responding)return
        sending=select.disabled=true
        for(const field of form.elements)field.disabled=true
        error.hidden=true
        try {
          const retain=keep?.checked?r.attachmentIds:[]
          if(retain.length+files.files.length>3)throw Error(t.images)
          const attachments=await Promise.all([...files.files].map(fileData))
          await api(path,{clientRequestId,previousId,expectedVersion:r?.currentVersion,type:type.value,title:title.value,
            description:body.value,expectedResult:expected.value,links:links.value.split(/\r?\n/).filter(Boolean),attachments,retain})
          drafts.delete(key)
          files.value=''
          sending=false
          await edit()
          await load()
        }catch(e){
          if(!r&&e.code==='version_conflict'&&await confirmDialog(t.retryChanged)){
            clientRequestId=crypto.randomUUID()
            remember()
          }
          error.textContent=e.message;error.hidden=false
        }finally{sending=select.disabled=false;for(const field of form.elements)field.disabled=false}
      }
      return true
    }
    async function load() {
      if(responding){
        const draft=responding
        try{
          const current=await api('requests/'+draft.id)
          if(responding!==draft)return
          const last=current.events.at(-1)
          draft.error.textContent=last?.revision===draft.revision?phaseLabel(last.state):t.changedHint+' '+phaseLabel(last?.state||current.status)
          draft.error.hidden=false
        }catch(e){draft.error.textContent=e.message;draft.error.hidden=false}
        return
      }
      const serial=++sequence
      const id=select.value
      description.textContent=s.iterations.find(it=>it.id===id)?.description||''
      description.hidden=!description.textContent
      list.setAttribute('aria-busy','true')
      try {
        const items=await api('iterations/'+encodeURIComponent(id)+'/requests')
        if(serial!==sequence||responding)return
        loadError.hidden=true
        const next=JSON.stringify(items.map(r=>[r.id,r.currentVersion,r.status,r.revision,r.updatedAt,r.cleaned]))
        if(next===signature)return
        signature=next
        latest=items
        if(!initialized){
          initialized=true
          editor.hidden=items.length>0&&!drafts.has(activeKey)
          toggle.setAttribute('aria-expanded',String(!editor.hidden))
        }
        toggle.hidden=!items.length
        render(items)
      } catch(e) {
        if(serial===sequence){loadError.textContent=e.message;loadError.hidden=false}
      } finally { if(serial===sequence) list.removeAttribute('aria-busy') }
    }
    function progress(card,r,meta){
      const key='seen:'+identityId+':'+r.id
      const badge=add(meta,'span',t.unread,'badge')
      try{badge.hidden=!r.revision||Number(sessionStorage.getItem(key))>=r.revision}catch{badge.hidden=true}
      const details=add(card,'details',null,'more')
      add(details,'summary',t.timeline)
      const log=add(details,'div',null,'stack')
      details.ontoggle=async()=>{
        if(!details.open||log.childElementCount)return
        try{
          const full=await api('requests/'+r.id)
          if(!card.isConnected)return
          for(const event of full.events){
            const entry=add(log,'div',null,'version')
            const title=event.action==='deliver'?format(t.round,{count:event.round}):event.action==='update'?t.updatedProgress:phaseLabel(event.state)
            add(entry,'time',when(event.at),'muted')
            content(entry,{...event,title,description:event.note,expectedResult:event.instructions,links:[]})
            for(const url of event.links){
              const a=add(entry,'a',url)
              a.href=url;a.target='_blank';a.rel='noreferrer'
            }
          }
          if(!badge.hidden){
            const observer=new IntersectionObserver(entries=>{
              if(document.hidden||!details.open||!entries.some(e=>e.isIntersecting))return
              badge.hidden=true
              try{sessionStorage.setItem(key,String(r.revision))}catch{}
              observer.disconnect()
              observers.delete(observer)
            })
            observers.add(observer)
            observer.observe(log.lastElementChild||log)
          }
        }catch(e){details.open=false;reportError(e.message)}
      }
      if(r.phase!=='awaiting_verification')return
      details.open=true
      const actions=add(card,'div',null,'actions')
      for(const action of ['feedback','complete'])button(actions,action==='complete'?t.verify:t.issue,()=>{
        actions.hidden=true
        const form=add(card,'form',null,'stack')
        const note=field(form,action==='complete'?t.verifyNote:t.issueNote,'textarea')
        note.required=action==='feedback';note.maxLength=10000
        let files
        if(action==='feedback')files=uploadField(form,t.images)
        const error=add(form,'p',null,'error')
        error.hidden=true
        const operation=crypto.randomUUID()
        const buttons=add(form,'div',null,'actions')
        button(buttons,t.dismiss,async()=>{
          if(drafts.has(operation)&&!(await confirmDialog(t.discardEdit)))return
          form.remove();actions.hidden=false;select.disabled=filter.disabled=false;responding=false;drafts.delete(operation)
          void load()
        },'btn ghost')
        add(buttons,'button',action==='complete'?t.verify:t.respond,'btn primary')
        if(responding||sending){form.remove();actions.hidden=false;return}
        select.disabled=filter.disabled=true
        responding={id:r.id,revision:r.revision,error}
        form.oninput=()=>drafts.set(operation,{id:r.id,revision:r.revision,note:note.value})
        form.onsubmit=async event=>{
          event.preventDefault()
          for(const field of form.elements)field.disabled=true
          try{
            const images=Array.from(files?.files||[])
            if(images.length>3)throw Error(t.images)
            const attachments=await Promise.all(images.map(fileData))
            await api('requests/'+r.id+'/progress',{action,note:note.value,attachments,operation,revision:r.revision})
            drafts.delete(operation)
            responding=select.disabled=filter.disabled=false
            form.remove()
            await load()
          }catch(e){error.textContent=e.message;error.hidden=false}
          finally{for(const field of form.elements)field.disabled=false}
        }
      },action==='complete'?'btn primary':'btn ghost')
    }
    const observers=new Set()
    let responding=false
    const auto=()=>{if(!document.hidden&&!sending&&!responding&&!list.hasAttribute('aria-busy'))void load()}
    document.addEventListener('visibilitychange',auto)
    window.addEventListener('focus',auto)
    setInterval(auto,30000)
    function render(items) {
      for(const observer of observers)observer.disconnect()
      observers.clear()
      attention.replaceChildren()
      const mine=items.filter(r=>['awaiting_verification','needs_info'].includes(r.phase))
      attention.hidden=!mine.length
      if(mine.length)add(attention,'h2',t.forMe+' · '+mine.length)
      const finished=['closed','completed','withdrawn','rejected','collected']
      const rest=items.filter(r=>!mine.includes(r)&&(filter.value==='allRequests'||finished.includes(r.phase)===(filter.value==='ended')))
      list.replaceChildren()
      count.textContent=String(rest.length)
      if(!items.length){empty(list,t.noRequests);editor.hidden=false}
      for(const r of [...mine,...rest]) {
        const card=add(mine.includes(r)?attention:list,'article',null,'card request')
        card.dataset.status=r.phase
        const meta=add(card,'div',null,'meta')
        add(meta,'span',phaseLabel(r.phase),'badge s-'+r.phase)
        add(meta,'span',t[r.type],'tag')
        add(meta,'span','v'+r.currentVersion,'muted meta-version')
        const metaEnd=add(meta,'span',null,'meta-end')
        add(metaEnd,'time',format(t.updated,{time:when(r.updatedAt)}),'muted when').dateTime=new Date(r.updatedAt).toISOString()
        add(metaEnd,'small',finished.includes(r.phase)?t.endedHint:['needs_info','awaiting_verification'].includes(r.phase)?t.nextGuest:t.nextOwner,'muted')
        content(card,r)
        if(r.previousId)add(card,'small',t.previousRequest+' · '+(items.find(item=>item.id===r.previousId)?.title||r.previousId),'muted')
        if(finished.includes(r.phase))button(card,t.fromHistory,async()=>{if(!responding&&await edit(undefined,r)!==false)editor.scrollIntoView()},'btn sm')
        if(r.externalNote) {
          const note=add(card,'div',null,'feedback')
          add(note,'span',t.feedback,'eyebrow')
          add(note,'p',r.externalNote)
        }
        if(r.revision)progress(card,r,meta)
        const editable=['pending','needs_info'].includes(r.status)
        if(!editable && r.currentVersion<2) continue
        const actions=add(card,'div',null,'actions')
        if(editable) {
          button(actions,t.edit,async()=>{if(await edit(r)!==false)editor.scrollIntoView({behavior:'smooth',block:'start'})},'btn sm')
          button(actions,t.withdraw,async()=>{
            const key=keyFor(r)
            if(sending || (drafts.has(key)&&!(await confirmDialog(t.discardEdit))))return
            await api('requests/'+r.id+'/withdraw',{expectedVersion:r.currentVersion})
            drafts.delete(key)
            if(key===activeKey){editor.querySelector('input[type=file]').value='';await edit()}
            await load()
          },'btn sm ghost danger')
        }
        let history
        if(r.currentVersion>1)button(actions,t.history,async()=>{
          if(history){history.open=!history.open;return}
          const full=await api('requests/'+r.id)
          history=add(card,'details',null,'history')
          add(history,'summary',t.history)
          for(const v of full.versions){
            const version=add(history,'div',null,'version')
            add(version,'span','v'+v.version,'badge')
            content(version,v)
          }
          history.open=true
        },'btn sm ghost')
      }
    }
    select.onchange=async()=>{if(!await edit()){select.value=iteration;return}list.replaceChildren();attention.replaceChildren();signature='';latest=[];initialized=false;count.textContent='0';load()}
    await edit();await load()
  }
  if(location.pathname==='/check'){empty(shell(),t.connected);return}
  const token=location.pathname.split('/')[2]
  ;(token?invite(token):app()).catch(e=>empty(shell(),e.message===t.offline?t.offline:token?t.expired:t.invite))
})();`
