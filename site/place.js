export function check(ok, message) {
  if (!ok) throw new Error(message)
}
export const hash = x => typeof x === 'string' && /^0x[\da-f]{64}$/i.test(x)
export const address = x => typeof x === 'string' && /^0x[\da-f]{40}$/i.test(x) && BigInt(x) !== 0n
export const hex = bytes => '0x' + Array.from(bytes, n => n.toString(16).padStart(2,'0')).join('')

// Ethereum Keccak-256, 136-byte rate, little-endian 64-bit lanes.
const rotations = [0,1,62,28,27,36,44,6,55,20,3,10,43,25,39,41,45,15,21,8,18,2,61,56,14]
const rounds = [
  0x1n,0x8082n,0x800000000000808an,0x8000000080008000n,
  0x808bn,0x80000001n,0x8000000080008081n,0x8000000000008009n,
  0x8an,0x88n,0x80008009n,0x8000000an,0x8000808bn,0x800000000000008bn,
  0x8000000000008089n,0x8000000000008003n,0x8000000000008002n,
  0x8000000000000080n,0x800an,0x800000008000000an,0x8000000080008081n,
  0x8000000000008080n,0x80000001n,0x8000000080008008n
]
function rotate(x, count) {
  const n = BigInt(count)
  return BigInt.asUintN(64, (x << n) | (x >> (64n-n)))
}
export function keccak(data) {
  const bytes = Array.from(data.slice(2).match(/../g) || [], x => parseInt(x,16))
  bytes.push(1)
  while (bytes.length % 136) bytes.push(0)
  bytes[bytes.length-1] |= 128
  let a = Array(25).fill(0n)
  for (let i=0; i<bytes.length; i+=136) {
    for (let j=0; j<136; j++) a[j>>3] ^= BigInt(bytes[i+j]) << BigInt(8*(j%8))
    for (const rc of rounds) {
      const c = a.slice(0,5).map((v,x) => v ^ a[x+5] ^ a[x+10] ^ a[x+15] ^ a[x+20])
      const b = []
      for (let j=0; j<25; j++) {
        const x=j%5, y=Math.floor(j/5)
        b[y+5*((2*x+3*y)%5)] = rotate(a[j]^c[(x+4)%5]^rotate(c[(x+1)%5],1),rotations[j])
      }
      a = b.map((v,j) => v ^ (~b[j-j%5+(j+1)%5] & b[j-j%5+(j+2)%5]))
      a[0] ^= rc
    }
  }
  return hex(Array.from({length:32},(_,j)=>Number((a[j>>3] >> BigInt(8*(j%8))) & 255n)))
}

const root = '0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8'
export const pools = {
  individuals: {label:'Individuals', first:61, last:1530, root:'0x2df0507d', next:'0x8713857d',
    claimed:'0x9cfff685', eligible:'0xbac17459', claim:'0xe57e0828'},
  organisations: {label:'Organisations', first:1531, last:3000, root:'0x12d4080d', next:'0xa386e7c2',
    claimed:'0xdd6edbe0', eligible:'0x28996fbe', claim:'0x44a78266'}
}
export function poolOf(id) {
  check(Number.isInteger(id) && id>=1 && id<=3000,'Invalid place ID')
  return id<=60 ? 'Founder' : id<=1530 ? 'Individuals' : 'Organisations'
}
function matchesCreation(d,r) {
  if(r.contractAddress!=null)return r.contractAddress.toLowerCase()===d.contract.toLowerCase()
  // Factory transactions have no top-level contractAddress.
  const topic='0xdeaa91b6123d068f5821d0fb0678463d1a8a6079fe8af5de3ce5e896dcf9133d'
  function allocation(first,last,to) {
    const topics=[topic,'0x'+word(first),'0x'+word(0),'0x'+word(to)]
    return r.logs?.some(log=>!log.removed && log.address.toLowerCase()===d.contract.toLowerCase() &&
      log.data.toLowerCase()==='0x'+word(last) && log.topics.length===4 &&
      topics.every((value,i)=>log.topics[i].toLowerCase()===value))
  }
  return allocation(1,60,d.founder) && allocation(61,3000,d.contract)
}
export function validate(d,p,r) {
  check(d?.chainId === 11155111 && address(d.contract) && hash(d.transactionHash) &&
    address(d.founder) && d.contract.toLowerCase()!==d.founder.toLowerCase() &&
    hash(d.codeHash) && Number.isSafeInteger(Number(d.blockNumber)) && Number(d.blockNumber)>0,
    'Invalid deployment')
  check(['0x1',1,'1'].includes(r?.status) && hash(r.blockHash) &&
    r.transactionHash?.toLowerCase()===d.transactionHash.toLowerCase() &&
    matchesCreation(d,r) &&
    BigInt(r.blockNumber)===BigInt(d.blockNumber),'Invalid deployment receipt')
  for(const key of Object.keys(pools)) {
    const tree=p?.[key]
    check(d[key+'Root']?.toLowerCase()===root && tree?.root?.toLowerCase()===root &&
      tree.proofs && Object.keys(tree.proofs).length===1,'Invalid '+key+' tree')
    const [[member,proof]]=Object.entries(tree.proofs)
    check(address(member) && member===member.toLowerCase() && keccak(member)===root &&
      Array.isArray(proof) && proof.length===0,'Invalid '+key+' proof')
  }
}
const word = n => BigInt(n).toString(16).padStart(64,'0')
const array = proof => word(proof.length)+proof.map(x=>x.slice(2)).join('')
export const claimData = (key,proof) => pools[key].claim+word(32)+array(proof)

export async function simulate(rpc,d,account,s,key) {
  const group=s.groups[key]
  check(!group.reason,group.reason)
  const tx={from:account,to:d.contract,value:'0x0',data:claimData(key,group.proof)}
  const result=await rpc('eth_call',[tx,s.block])
  check(hash(result) && Number(result)===group.nextId,'Unexpected simulated place')
  return tx
}
export async function snapshot(rpc,d,p,account,id) {
  const pool=poolOf(id)
  const block = await rpc('eth_blockNumber')
  check(/^0x[0-9a-f]+$/i.test(block) && BigInt(block)>=BigInt(d.blockNumber),'Deployment block unavailable')
  const code = await rpc('eth_getCode',[d.contract,block])
  check(/^0x([a-f0-9]{2})+$/i.test(code) && keccak(code)===d.codeHash.toLowerCase(),'Runtime code mismatch')
  async function read(data) {
    const result = await rpc('eth_call',[{to:d.contract,data},block])
    check(hash(result),'Invalid contract response')
    return result.toLowerCase()
  }
  check(await read('0x4d853ee5')==='0x'+word(d.founder),'Founder mismatch')
  async function eligibility([key,g]) {
    check(await read(g.root)===root,'Merkle root mismatch')
    const proof=p[key].proofs[account.toLowerCase()]
    const [next,claimed,allowed]=await Promise.all([
      read(g.next),read(g.claimed+word(account)),
      proof ? read(g.eligible+word(account)+word(64)+array(proof)) : 0
    ])
    const nextId=Number(next)
    check(nextId>=g.first && nextId<=g.last+1 && BigInt(claimed)<=1n && BigInt(allowed)<=1n,
      'Invalid pool state')
    const reason=BigInt(claimed) ? 'Already claimed' : nextId>g.last ? 'All places claimed' :
      !BigInt(allowed) ? 'Not on allowlist' : ''
    return [key,{nextId,proof,reason}]
  }
  const [entries,ownerWord,uri,receipt] = await Promise.all([
    Promise.all(Object.entries(pools).map(eligibility)),
    read('0x6352211e'+word(id)),
    rpc('eth_call',[{to:d.contract,data:'0xc87b56dd'+word(id)},block]),
    read('0x45164e7b'+word(id))
  ])
  check(BigInt(ownerWord)<2n**160n && BigInt(ownerWord)>0n,'Invalid owner')
  const owner='0x'+ownerWord.slice(-40)
  const content=await decode(uri,receipt,id,d.contract)
  const holder=owner===d.contract.toLowerCase()?null:owner
  check(content.json.holder_address===holder,'Metadata owner mismatch')
  return {block,groups:Object.fromEntries(entries),pool,owner,...content}
}

async function decode(uri,receipt,id,contract) {
  check(/^0x[\da-f]+$/i.test(uri) && BigInt('0x'+uri.slice(2,66))===32n,'Invalid token URI')
  const length=Number('0x'+uri.slice(66,130))
  check(length>0 && uri.length===130+64*Math.ceil(length/32),'Invalid URI length')
  const data=uri.slice(130,130+2*length).replace(/../g,x=>String.fromCharCode(parseInt(x,16)))
  const prefix='data:application/json;base64,'
  check(data.startsWith(prefix),'Expected base64 JSON')
  const bytes=Uint8Array.from(atob(data.slice(prefix.length)),c=>c.charCodeAt(0))
  const digest=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
  check(digest===receipt,'SHA-256 mismatch. Place hidden.')
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  const json=JSON.parse(raw)
  check(String(json.id)===String(id) && String(json.chainId)==='11155111' &&
    json.collection?.toLowerCase()===contract.toLowerCase() && json.place_value===1 &&
    Object.keys(json).join(',')==='id,chainId,collection,name,tile_id,holder_address,words,place_value,bound_key' &&
    typeof json.name==='string' && json.tile_id===null && json.words===null &&
    (json.bound_key===null || address(json.bound_key)), 'Metadata does not match this place')
  return {json,bytes,raw,digest}
}

const event='0xd8138f8a3f377c5259ca548e70e4c2de94f129f5a11036a15b69513cba2b426a'
export function mined(receipt,tx,contract,account,key) {
  check(receipt.transactionHash.toLowerCase()===tx.toLowerCase(),'Unexpected transaction receipt')
  check(receipt.status==='0x1','Claim reverted')
  const logs=receipt.logs.filter(l=>!l.removed && l.address.toLowerCase()===contract.toLowerCase() &&
    l.topics.length===3 && l.topics[0].toLowerCase()===event &&
    l.topics[1].toLowerCase()==='0x'+word(account) && hash(l.topics[2]))
  const id=Number(logs[0]?.topics[2])
  check(logs.length===1 && poolOf(id)===pools[key].label,'Missing or ambiguous Claimed event')
  return id
}
