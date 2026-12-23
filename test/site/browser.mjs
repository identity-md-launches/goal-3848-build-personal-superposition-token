import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {keccak} from '../../site/place.js'
const {chromium}=await import(process.env.IMD_PLAYWRIGHT || 'playwright')
const account='0x4e0fa57bde726079356537e2f34d671e9f41adbc'
const contract='0x'+'ab'.repeat(20)
const root='0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8'
assert.equal(keccak(account),root)
assert.equal(keccak('0x'+'ab'.repeat(272)),'0x0245c297e7ae739cbe32c757a55bdb3064c9e0fdf25941d9496ac21e5efeed35')
const deployment={chainId:11155111,contract,transactionHash:'0x'+'11'.repeat(32),blockNumber:1,founder:account,individualsRoot:root,organisationsRoot:root,
  codeHash:'0x07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d'}
const group={root,proofs:{[account]:[]}}
const proofs={individuals:group,organisations:group}
const receipt={contractAddress:contract,transactionHash:deployment.transactionHash,status:'0x1',blockNumber:'0x1',blockHash:'0x'+'33'.repeat(32)}
const tx='0x'+'22'.repeat(32)
const browser=await chromium.launch()
try {
  const page=await browser.newPage({permissions:['clipboard-read','clipboard-write']})
  page.setDefaultTimeout(4000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  let missing=true
  await page.route('**/*',async route=>{
    const name=new URL(route.request().url()).pathname.slice(1)
    if(name==='receipt.json')return route.fulfill(missing?{status:404}:{json:receipt})
    if(name==='deployment.json'||name==='proofs.json')
      return route.fulfill({json:name==='deployment.json'?deployment:proofs})
    assert.ok(['index.html','mark.svg','style.css','app.js','place.js'].includes(name))
    await route.fulfill({path:'site/'+name})
  })
  await page.addInitScript(({account,contract,root,tx})=>{
    const word=n=>BigInt(n).toString(16).padStart(64,'0')
    const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
    const events={}
    const m=window.mock={chain:'0x1',accounts:[],logs:[],mode:'ok',bound:false}
    const provider={
      on(name,fn){events[name]=fn},
      async request({method,params=[]}){
        m.logs.push([method,params])
        switch(method){
          case 'eth_chainId':return m.chain
          case 'wallet_switchEthereumChain':m.chain=params[0].chainId; events.chainChanged();return null
          case 'eth_requestAccounts':m.accounts=[account];events.accountsChanged();return m.accounts
          case 'eth_accounts':return m.accounts
          case 'eth_blockNumber':return m.advanced?'0x43':'0x42'
          case 'eth_getCode':return m.mode==='code'?'0x6001':'0x6000'
          case 'eth_sendTransaction':
            if(m.mode==='reject')throw {code:4001}
            m.org=params[0].data.startsWith('0x44a78266')
            return tx
          case 'eth_getTransactionReceipt':
            if(m.mode==='pending')return null
            m.bound=true
            return {status:m.mode==='revert'?'0x0':'0x1',transactionHash:tx,
              logs:[{address:m.mode==='wrong'?account:contract,topics:[
                '0xd8138f8a3f377c5259ca548e70e4c2de94f129f5a11036a15b69513cba2b426a',
                '0x'+word(account),'0x'+word(m.org?1531:62)]}]}
          case 'eth_call':{
            const data=params[0].data
            const id=Number('0x'+(data.slice(10)||'0'))
            const raw=JSON.stringify({id,chainId:11155111,collection:contract,
              name:'<img src=x onerror=alert(1)>',tile_id:null,holder_address:id<=60||m.bound?account:null,words:null,place_value:1,
              bound_key:m.bound?account:null},null,2)+'\n'
            const bytes=new TextEncoder().encode(raw)
            switch(data.slice(0,10)){
              case '0x4d853ee5':return '0x'+word(account)
              case '0x12d4080d':
              case '0x2df0507d':return m.mode==='root'?tx:root
              case '0xa386e7c2':return '0x'+word(m.org?1532:1531)
              case '0x8713857d':return '0x'+word(m.mode==='empty'?1531:m.advanced?62:m.bound?63:61)
              case '0xdd6edbe0':return '0x'+word(!!m.org)
              case '0x9cfff685':return '0x'+word(m.bound)
              case '0x28996fbe':
              case '0xbac17459':return '0x'+word(m.mode!=='deny')
              case '0x6352211e':return '0x'+word(id<=60||m.bound?account:contract)
              case '0xc87b56dd':{
                m.raw=raw
                const uri='data:application/json;base64,'+btoa(String.fromCharCode(...bytes))
                return '0x'+word(32)+word(uri.length)+hex(new TextEncoder().encode(uri)).padEnd(Math.ceil(uri.length/32)*64,'0')
              }
              case '0x45164e7b':return m.mode==='digest'?tx:'0x'+hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
              case '0x44a78266':return '0x'+word(1531)
              case '0xe57e0828':
                if(m.mode==='stale'){m.accounts=[contract];events.accountsChanged()}
                if(m.mode==='advance')m.advanced=true
                if(m.mode==='fail')throw Error('Simulation failed')
                return '0x'+word(61)
            }
          }
        }
        throw Error(method)
      }
    }
    window.addEventListener('eip6963:requestProvider',()=>window.dispatchEvent(
      new CustomEvent('eip6963:announceProvider',{detail:{provider,info:{name:'Offline'}}})))
  },{account,contract,root,tx})
  const click=id=>page.click('#'+id)
  const wait=text=>page.waitForFunction(t=>['status','individuals'].some(id=>document.getElementById(id).textContent.includes(t)),text)
  const set=values=>page.evaluate(o=>Object.assign(mock,o)&&true,values)
  const sends=()=>page.evaluate(()=>mock.logs.filter(([m])=>m==='eth_sendTransaction'))
  async function layout(label){
    for(const [width,height] of [[320,568],[390,844],[1440,900]]){
      await page.setViewportSize({width,height})
      const box=await page.locator('#claim').boundingBox()
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      console.log(label,width,'claim bottom',box.y+box.height)
      assert.ok(box.y+box.height<=height)
      if(process.argv.includes('--screens'))await page.screenshot({path:'test/scratch/'+label+width+'.png'})
    }
  }
  await page.goto('http://localhost/index.html')
  await wait('Read-only')
  assert.ok(await page.isDisabled('#individuals'))
  await layout('absent')
  missing=false
  await click('refresh')
  await wait('Switch')
  assert.ok(!await page.evaluate(()=>mock.logs.some(([m])=>m==='eth_requestAccounts')))
  await click('connect')
  await wait('eligible')
  assert.equal((await sends()).length,0)
  await layout('verified')
  await page.fill('#number','3000')
  await page.press('#number','Enter')
  await wait('Verified #3000')
  assert.ok(await page.isDisabled('#next'))
  assert.equal(await page.textContent('#state'),'Organisations · UNBOUND')
  assert.equal(await page.locator('img').count(),0)
  const [download]=await Promise.all([page.waitForEvent('download'),click('download')])
  const bytes=await readFile(await download.path())
  assert.equal(bytes.toString(),await page.evaluate(()=>mock.raw))
  const digest='0x'+createHash('sha256').update(bytes).digest('hex')
  assert.equal(await page.textContent('#digest'),digest)
  await click('copy')
  await wait('copied')
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),digest)
  for(const [mode,message] of Object.entries({digest:'SHA-256 mismatch',code:'Runtime',root:'Merkle',empty:'All places',deny:'allowlist'})){
    await set({mode})
    await click('refresh')
    await wait(message)
    assert.ok(await page.isDisabled('#individuals'))
    if(mode==='digest')assert.ok(await page.isHidden('#content'))
  }
  for(const [mode,message] of Object.entries({fail:'Simulation failed',advance:'Next place changed',stale:'allowlist',reject:'rejected',revert:'reverted',wrong:'Claimed event',pending:'pending'})){
    await set({mode:'ok',accounts:[account],bound:false,advanced:false})
    await click('refresh')
    await wait('eligible')
    await set({mode})
    await click('individuals')
    await wait(message)
    if(['fail','advance','stale'].includes(mode))assert.equal((await sends()).length,0)
    assert.ok(await page.isDisabled('#individuals'))
  }
  await set({mode:'ok'})
  await click('refresh')
  await wait('Already claimed')
  assert.equal(await page.textContent('#title'),'Place #62')
  assert.equal(await page.textContent('#state'),'Individuals · BOUND')
  assert.ok(await page.isDisabled('#individuals'))
  assert.ok(await page.isEnabled('#organisations'))
  await page.locator('#content summary').first().click()
  await page.locator('#content summary').last().click()
  assert.ok((await page.textContent('#fields')).includes(account))
  assert.ok((await page.textContent('#fields')).includes(contract))
  assert.equal(await page.locator('img').count(),0)
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:844})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await click('organisations')
  await wait('Verified #1531')
  assert.equal(await page.textContent('#state'),'Organisations · BOUND')
  assert.ok(await page.isDisabled('#organisations'))
  const logs=await page.evaluate(()=>mock.logs)
  const lastSend=logs.findLastIndex(([method])=>method==='eth_sendTransaction')
  for(const [i,[method,params]] of logs.entries()){
    if(['eth_call','eth_getCode'].includes(method))assert.ok(['0x42','0x43'].includes(params[1]))
    if(method==='eth_sendTransaction'){
      const data=(i===lastSend?'0x44a78266':'0xe57e0828')+'20'.padStart(64,'0')+'0'.repeat(64)
      assert.deepEqual(params[0],{to:contract,from:account,value:'0x0',chainId:'0xaa36a7',data})
      assert.equal(logs[i-4][1][0].data,data)
    }
  }
  assert.deepEqual(errors,[])
  console.log('Offline claim checks passed')
} finally {await browser.close()}
