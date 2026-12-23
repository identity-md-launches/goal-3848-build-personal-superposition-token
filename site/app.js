import {address,check,hash,validate,snapshot,pools,simulate,mined} from './place.js'

const el = id => document.getElementById(id)
const show = (id,value) => { el(id).textContent=value }
const status = value => show('status',value)
const wallets=[]
let provider, deployment, proofs, version=0, selected=1, ready, download
let submitting=false, pending, timer, connecting=false
const chain='0xaa36a7'
function buttons() {
  for(const key of Object.keys(pools)) {
    const group=ready?.groups[key]
    el(key).disabled=!group || !!group.reason || submitting || !!pending || connecting
    show(key,pools[key].label+' · '+(group?.reason || 'Claim next place'))
  }
  for(const input of el('browse').elements)input.disabled=!deployment
  el('connect').disabled=!deployment || !provider || submitting || connecting
  el('wallet').disabled=submitting || connecting
  el('prev').disabled=!deployment || selected===1
  el('next').disabled=!deployment || selected===3000
}
function clear() {
  version++
  ready=null
  clearTimeout(timer)
  el('content').hidden=true
  if(download) URL.revokeObjectURL(download)
  el('download').removeAttribute('href')
  for(const key of ['account','fields','digest','raw']) show(key,'')
  show('title','Awaiting verification')
  show('state','No place loaded')
  show('connect','Connect wallet')
  buttons()
  return version
}
function display(s) {
  const j=s.json
  show('title','Place #'+selected)
  show('state',s.pool+' · '+(selected<=60?'Direct allocation':j.bound_key===null?'UNBOUND':'BOUND'))
  for(const [name,value] of Object.entries({
    'Original claimant':j.bound_key,'Current owner':s.owner,Name:j.name,Tile:j.tile_id,
    Holder:j.holder_address,Words:j.words,Collection:j.collection,Chain:j.chainId,Block:Number(s.block)
  })) {
    const dt=document.createElement('dt'),dd=document.createElement('dd')
    dt.textContent=name
    dd.textContent=JSON.stringify(value)
    el('fields').append(dt,dd)
  }
  show('digest',s.digest)
  show('raw',s.raw)
  download=URL.createObjectURL(new Blob([s.bytes],{type:'application/json'}))
  el('download').href=download
  el('download').download='place-'+selected+'.json'
  el('content').hidden=false
}
function report(error) {
  status(error.code===4001 ? 'Wallet request rejected.' : error.message || 'Wallet unavailable. Refresh to retry.')
}
function session(v) {
  const wallet=provider
  const guard=()=>check(v===version && provider===wallet,'Wallet or selection changed. Refresh.')
  async function rpc(method,params=[]) {
    guard()
    const result=await wallet.request({method,params})
    guard()
    return result
  }
  async function identity(expected) {
    check(BigInt(await rpc('eth_chainId'))===11155111n,'Switch to Sepolia with the wallet button.')
    const [a]=await rpc('eth_accounts')
    check(address(a),'Connect a wallet to verify a place.')
    check(!expected || a.toLowerCase()===expected,'Account changed. Refresh.')
    return a.toLowerCase()
  }
  return {rpc,identity,guard}
}
async function file(name) {
  const response=await fetch('./'+name+'.json',{cache:'no-store',redirect:'error'})
  check(response.ok,name+' unavailable')
  return response.json()
}
function choose(id) {
  selected=id
  el('number').value=String(id)
  buttons()
}
async function refresh() {
  const v=clear()
  if(!deployment) {
    try {
      const [d,p,r]=await Promise.all([file('deployment'),file('proofs'),file('receipt')])
      if(v!==version)return
      validate(d,p,r)
      deployment=d
      proofs=p
      show('deployment',JSON.stringify({deployment:d,receipt:r},null,2))
    } catch {
      if(v===version)status('Read-only. Missing or invalid deployment.json, proofs.json or receipt.json.')
      return
    }
  }
  buttons()
  if(!provider)return status('Read-only. Open this page in a wallet browser or install a browser wallet.')
  const {rpc,identity,guard}=session(v)
  status('Checking Sepolia…')
  try {
    const onChain=BigInt(await rpc('eth_chainId'))===11155111n
    show('connect',onChain?'Connect wallet':'Switch to Sepolia')
    if(!onChain)return status('Switch to Sepolia to continue.')
    if(pending) {
      const receipt=await rpc('eth_getTransactionReceipt',[pending.tx])
      if(!receipt) {
        status('Claim pending. Checking for confirmation…')
        timer=setTimeout(refresh,4000)
        return
      }
      const {tx,account,key}=pending
      pending=null
      try {
        const id=mined(receipt,tx,deployment.contract,account,key)
        choose(id)
        show('tx',pools[key].label+' claim confirmed · '+tx)
      } catch(error) {
        show('tx','Claim transaction · '+tx+' · '+error.message)
        throw error
      }
    }
    const account=await identity()
    show('connect',account.slice(0,6)+'…'+account.slice(-4))
    show('account','Wallet · '+account)
    status('Verifying place and eligibility…')
    const s=await snapshot(rpc,deployment,proofs,account,selected)
    await identity(account)
    guard()
    display(s)
    ready={...s,account}
    const available=Object.values(s.groups).some(g=>!g.reason)
    status('Verified #'+selected+'. '+(available?'Wallet eligible.':'No claims available.'))
  } catch(error) {
    if(v===version)report(error)
  } finally { buttons() }
}
el('connect').onclick=async()=>{
  connecting=true
  buttons()
  const w=provider
  try {
    if(BigInt(await w.request({method:'eth_chainId'}))!==11155111n)
      await w.request({method:'wallet_switchEthereumChain',params:[{chainId:chain}]})
    await w.request({method:'eth_requestAccounts'})
    await refresh()
  } catch(error) { report(error) }
  finally { connecting=false; buttons() }
}
for(const key of Object.keys(pools))el(key).onclick=async()=>{
  if(el(key).disabled)return
  submitting=true
  buttons()
  const v=version, {account,groups}=ready
  const {rpc,identity,guard}=session(v)
  try {
    status('Checking claim…')
    await identity(account)
    let tx
    for(let attempt=0;attempt<2;attempt++) {
      const fresh=await snapshot(rpc,deployment,proofs,account,selected)
      guard()
      check(groups[key].nextId===fresh.groups[key].nextId,'Next place changed. Refresh to review.')
      await identity(account)
      tx=await simulate(rpc,deployment,account,fresh,key)
      const head=await rpc('eth_blockNumber')
      await identity(account)
      guard()
      if(head===fresh.block)break
      check(attempt===0,'Chain advanced during simulation. Refresh and try again.')
    }
    status('Review the claim in your wallet.')
    // Keep the returned hash even if a wallet event invalidates the current view.
    const result=await provider.request({method:'eth_sendTransaction',params:[{...tx,chainId:chain}]})
    check(hash(result),'Wallet did not return a transaction hash. Check wallet history.')
    pending={tx:result,account,key}
    show('tx','Pending claim transaction · '+result)
    await refresh()
  } catch(error) {
    if(v===version) {
      clear()
      report(error)
    }
  } finally { submitting=false; buttons() }
}
el('copy').onclick=async()=>{
  try {
    const v=version
    await navigator.clipboard.writeText(el('digest').textContent)
    if(v===version && !submitting)status('SHA-256 copied.')
  } catch { el('digest').focus(); status('Select the SHA-256 and copy manually.') }
}
el('browse').onsubmit=e=>{
  e.preventDefault()
  const id=Number(el('number').value)
  if(!Number.isInteger(id)||id<1||id>3000)return status('Enter a place from 1 to 3000.')
  choose(id)
  refresh()
}
for(const [key,step] of [['prev',-1],['next',1]]) el(key).onclick=()=>{
  choose(selected+step)
  refresh()
}
el('refresh').onclick=refresh
const events=['accountsChanged','chainChanged','disconnect','connect']
function selectWallet() {
  for(const name of events)provider?.removeListener?.(name,refresh)
  provider=wallets[Number(el('wallet').value)]
  for(const name of events)provider.on?.(name,refresh)
  refresh()
}
el('wallet').onchange=selectWallet
function add(wallet,name) {
  if(!wallet || typeof wallet.request!=='function'||wallets.includes(wallet))return
  el('wallet').add(new Option(name,String(wallets.length)))
  wallets.push(wallet)
  el('wallet').hidden=wallets.length<2
  if(!provider)selectWallet()
}
window.addEventListener('eip6963:announceProvider',e=>add(e.detail?.provider,e.detail?.info?.name))
window.dispatchEvent(new Event('eip6963:requestProvider'))
function fallback(){ add(window.ethereum,'Browser wallet') }
window.addEventListener('ethereum#initialized',fallback)
fallback()
if(!provider)refresh()
