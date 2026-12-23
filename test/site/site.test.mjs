import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { validate, snapshot, simulate, mined, poolOf, keccak } from '../../site/place.js'

const trees=JSON.parse(readFileSync(new URL('../../tools/tree/sepolia-groups.json',import.meta.url)))
const [member]=Object.keys(trees.individuals.proofs)
const contract='0x'+'ab'.repeat(20)
const transactionHash='0x'+'12'.repeat(32)
const d={chainId:11155111,contract,transactionHash,blockNumber:7,founder:member,
  codeHash:keccak('0x6000'),individualsRoot:trees.individuals.root,organisationsRoot:trees.organisations.root}
const receipt={status:'0x1',transactionHash,contractAddress:contract,blockNumber:'0x7',blockHash:'0x'+'34'.repeat(32)}
const word=n=>BigInt(n).toString(16).padStart(64,'0')
const abi=n=>'0x'+word(n)
const topic=s=>keccak('0x'+Buffer.from(s).toString('hex'))

test('requires all three matching files and the Sepolia single-leaf proofs',()=>{
  validate(d,trees,receipt)
  for(const args of [[null,trees,receipt],[d,null,receipt],[d,trees],[d,{individuals:trees.individuals},receipt],
    [d,trees,{...receipt,status:'0x0'}],[d,trees,{...receipt,blockNumber:8}],
    [d,trees,{...receipt,contractAddress:member}],[d,trees,{...receipt,transactionHash:receipt.blockHash}],
    [{...d,individualsRoot:transactionHash},trees,receipt]])assert.throws(()=>validate(...args))
  const bad=structuredClone(trees)
  bad.organisations.proofs[member].push(transactionHash)
  assert.throws(()=>validate(d,bad,receipt))
})

test('factory receipt links both allocations to the collection',()=>{
  const log=(first,last,to)=>({address:contract,data:abi(last),topics:[
    topic('ConsecutiveTransfer(uint256,uint256,address,address)'),abi(first),abi(0),abi(to)]})
  const factory={...receipt,contractAddress:null,logs:[log(1,60,member),log(61,3000,contract)]}
  validate(d,trees,factory)
  factory.logs.pop()
  assert.throws(()=>validate(d,trees,factory))
})

function mock(id,override={},holder=id<=60?member:null) {
  const bytes=Buffer.from(JSON.stringify({id,chainId:11155111,collection:contract,name:'place #'+id,
    tile_id:null,holder_address:holder,words:null,place_value:1,bound_key:id>60&&holder?member:null},null,2)+'\n')
  const digest='0x'+createHash('sha256').update(bytes).digest('hex')
  const uri=Buffer.from('data:application/json;base64,'+bytes.toString('base64'))
  const values={
    'founder()':abi(member),'individualsRoot()':d.individualsRoot,'organisationsRoot()':d.organisationsRoot,
    'claimedIndividual(address)':abi(0),'claimedOrganisation(address)':abi(0),
    'isIndividual(address,bytes32[])':abi(1),'isOrganisation(address,bytes32[])':abi(1),
    'nextIndividualId()':abi(61),'nextOrganisationId()':abi(1531),
    'claimIndividual(bytes32[])':abi(61),'claimOrganisation(bytes32[])':abi(1531),
    'ownerOf(uint256)':abi(holder??contract),'receiptOf(uint256)':digest,
    'tokenURI(uint256)':abi(32)+word(uri.length)+uri.toString('hex').padEnd(Math.ceil(uri.length/32)*64,'0'),
    ...override
  }
  const selectors=new Map(Object.keys(values).map(sig=>[topic(sig).slice(0,10),sig]))
  async function rpc(method,[tx,block]=[]) {
    if(method==='eth_blockNumber')return '0x42'
    assert.equal(block,'0x42')
    if(method==='eth_getCode'){assert.equal(tx,contract);return '0x6000'}
    assert.equal(method,'eth_call')
    assert.equal(tx.to,contract)
    const sig=selectors.get(tx.data.slice(0,10))
    assert.ok(sig,tx.data)
    const args=sig.includes('uint256')?word(id):sig.includes('(address,')?word(member)+word(64)+word(0):
      sig.includes('(address)')?word(member):sig.includes('(bytes32')?word(32)+word(0):''
    assert.equal(tx.data.slice(10),args)
    return values[sig]
  }
  return {rpc,bytes,digest,load:()=>snapshot(rpc,d,trees,member,id)}
}

test('same-block content and exact download bytes at all pool boundaries',async()=>{
  for(const [id,label] of [[1,'Founder'],[60,'Founder'],[61,'Individuals'],[1530,'Individuals'],
    [1531,'Organisations'],[3000,'Organisations']]){
    const m=mock(id), s=await m.load()
    assert.equal(s.pool,label)
    assert.deepEqual(Buffer.from(s.bytes),m.bytes)
    assert.equal(s.digest,m.digest)
  }
  for(const id of [0,3001,1.2])assert.throws(()=>poolOf(id))
  const transferred=await mock(61,{},'0x'+'cd'.repeat(20)).load()
  assert.equal(transferred.json.bound_key,member)
  assert.notEqual(transferred.owner,member)
})

test('no snapshot on content, root, founder or holder mismatch',async()=>{
  for(const change of [{'receiptOf(uint256)':transactionHash},{'individualsRoot()':transactionHash},
    {'organisationsRoot()':transactionHash},{'founder()':abi(contract)},{'ownerOf(uint256)':abi(member)}])
    await assert.rejects(mock(61,change).load(),/mismatch/)
})

test('zero-value simulations use separate paths and reject malformed results',async()=>{
  const m=mock(1),s=await m.load()
  for(const [key,sig] of [['individuals','claimIndividual(bytes32[])'],['organisations','claimOrganisation(bytes32[])']]){
    const tx=await simulate(m.rpc,d,member,s,key)
    assert.deepEqual(tx,{from:member,to:contract,value:'0x0',data:topic(sig).slice(0,10)+word(32)+word(0)})
    await assert.rejects(simulate(mock(1,{[sig]:abi(1)}).rpc,d,member,s,key),/simulated/)
  }
})

test('replay, exhaustion and denied proof disable only the affected group',async()=>{
  for(const [field,value,key] of [['claimedIndividual(address)',1,'individuals'],['nextIndividualId()',1531,'individuals'],
    ['nextOrganisationId()',3001,'organisations'],['isOrganisation(address,bytes32[])',0,'organisations']]){
    const m=mock(1,{[field]:abi(value)}),s=await m.load()
    await assert.rejects(simulate(m.rpc,d,member,s,key),/claimed|allowlist/)
    await simulate(m.rpc,d,member,s,key==='individuals'?'organisations':'individuals')
  }
})

test('mined event determines actual ID, rejects wrong group, duplicate, removed or reverted logs',()=>{
  const log={address:contract,topics:[topic('Claimed(address,uint256)'),abi(member),abi(1532)]}
  const read=(logs,key='organisations',status='0x1')=>mined({transactionHash,status,logs},transactionHash,contract,member,key)
  assert.equal(read([log]),1532)
  assert.throws(()=>read([log],'individuals'))
  assert.throws(()=>read([log],'organisations','0x0'))
  for(const logs of [[],[log,log],[{...log,removed:true}],[{...log,address:member}]])assert.throws(()=>read(logs))
})
