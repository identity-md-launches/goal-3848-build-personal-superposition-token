// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PlaceAccounts} from "../../src/accounts/PlaceAccounts.sol";
import {PlaceAccount, IERC6551PlaceAccount} from "../../src/accounts/PlaceAccount.sol";

interface Vm {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8, bytes32, bytes32);
    function prank(address sender) external;
    function deal(address who, uint256 newBalance) external;
    function chainId(uint256 newChainId) external;
    function warp(uint256 newTimestamp) external;
}

interface IERC721ReceiverLocal {
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4);
}

contract PlaceCollectionHarness is PlaceAccounts {
    mapping(uint256 => address) private _owner;
    mapping(uint256 => address) private _claimant;
    mapping(uint256 => uint256) private _epoch;

    event Transfer(address indexed from, address indexed to, uint256 indexed id);

    function ownerOf(uint256 id) public view override returns (address) {
        require(_owner[id] != address(0), "nonexistent");
        return _owner[id];
    }

    function claimantOf(uint256 id) public view override returns (address) {
        return _claimant[id];
    }

    function ownershipEpoch(uint256 id) public view override returns (uint256) {
        return _epoch[id];
    }

    function mintUnbound(uint256 id, address to) external {
        require(id != 0 && _owner[id] == address(0), "minted");
        _checkRecipient(id, to);
        _owner[id] = to;
        _epoch[id] = 1;
        emit Transfer(address(0), to, id);
    }

    function claim(uint256 id, address to) external {
        require(_owner[id] == msg.sender && _claimant[id] == address(0), "cannot claim");
        _checkRecipient(id, to);
        _owner[id] = to;
        _claimant[id] = msg.sender;
        ++_epoch[id];
        emit Transfer(msg.sender, to, id);
        _activateAccount(id);
        if (to.code.length != 0) {
            require(
                IERC721ReceiverLocal(to).onERC721Received(msg.sender, msg.sender, id, "")
                    == IERC721ReceiverLocal.onERC721Received.selector,
                "receiver"
            );
        }
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(_owner[id] == from && msg.sender == from && _claimant[id] != address(0), "unauthorized");
        _checkRecipient(id, to);
        _owner[id] = to;
        ++_epoch[id];
        emit Transfer(from, to, id);
        if (to.code.length != 0) {
            require(
                IERC721ReceiverLocal(to).onERC721Received(msg.sender, from, id, "")
                    == IERC721ReceiverLocal.onERC721Received.selector,
                "receiver"
            );
        }
    }

    function disable(uint256 id) external {
        require(msg.sender == _owner[id], "unauthorized");
        _owner[id] = address(0);
        ++_epoch[id];
    }

    function activateAgain(uint256 id) external {
        _activateAccount(id);
    }
}

contract CallbackProbe is IERC721ReceiverLocal {
    PlaceCollectionHarness public immutable collection;
    bool public sawActivated;
    bool public selfTransferRejected;

    constructor(PlaceCollectionHarness collection_) {
        collection = collection_;
    }

    function onERC721Received(address, address, uint256 id, bytes calldata) external returns (bytes4) {
        address account = collection.accountOf(id);
        sawActivated = collection.isAccountActive(id) && account.code.length != 0;
        (bool ok,) = address(collection)
            .call(abi.encodeWithSelector(collection.transferFrom.selector, address(this), account, id));
        selfTransferRejected = !ok;
        return this.onERC721Received.selector;
    }
}

contract PaymentTarget {
    uint256 public paid;

    function pay() external payable {
        paid += msg.value;
    }

    function fail() external pure {
        revert("target failed");
    }
}

contract ContractSeatOwner is IERC721ReceiverLocal {
    address public immutable signer;

    constructor(address signer_) {
        signer = signer_;
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        if (signature.length != 65) return 0xffffffff;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        return ecrecover(digest, v, r, s) == signer ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function callAccount(PlaceAccount account, address to, uint256 amount, bytes calldata data)
        external
        returns (bytes memory)
    {
        return account.execute(to, amount, data, 0);
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721ReceiverLocal.onERC721Received.selector;
    }
}

contract PlaceAccountsTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant ALICE_KEY = 0xA11CE;
    uint256 internal constant BOB_KEY = 0xB0B;
    PlaceCollectionHarness internal c;
    address internal alice;
    address internal bob;

    function setUp() public {
        c = new PlaceCollectionHarness();
        alice = vm.addr(ALICE_KEY);
        bob = vm.addr(BOB_KEY);
    }

    function _claim(uint256 id, address holder) internal returns (PlaceAccount account) {
        c.mintUnbound(id, holder);
        vm.prank(holder);
        c.claim(id, holder);
        account = PlaceAccount(payable(c.accountOf(id)));
    }

    function _sig(uint256 key, bytes32 digest) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function testDeterministicCreationAndBinding() public {
        address predicted = c.accountOf(1);
        require(predicted.code.length == 0, "preclaim code");
        PlaceAccount account = _claim(1, alice);
        require(address(account) == predicted && predicted.code.length != 0, "create2 mismatch");
        require(c.isAccountActive(1), "inactive");
        (uint256 chain, address collection, uint256 id) = account.token();
        require(chain == block.chainid && collection == address(c) && id == 1, "token");
        PlaceAccount.Binding memory b = account.binding();
        require(b.tokenChainId == block.chainid && b.accountChainId == block.chainid, "chains");
        require(b.collection == address(c) && b.tokenId == 1 && b.account == predicted, "coordinates");
        require(b.creator == address(c.accountFactory()) && b.implementation == predicted, "creator/implementation");
        require(b.salt == c.accountSalt(1) && b.provenance == account.provenance(), "provenance");
        require(
            account.activationClaimant() == alice && account.activationOwner() == alice
                && account.activationEpoch() == 2 && account.activationBlock() == block.number,
            "claim provenance"
        );
        require(
            b.provenance
                == keccak256(
                    abi.encode(
                        "PST_PLACE_ACCOUNT_V1",
                        block.chainid,
                        address(c),
                        uint256(1),
                        predicted,
                        address(c.accountFactory()),
                        alice,
                        alice,
                        uint256(2),
                        block.number
                    )
                ),
            "provenance hash"
        );
        require(account.owner() == alice && c.claimantOf(1) == alice, "owner/claimant");
    }

    function testEOAAuthenticationDomainAndEpoch() public {
        PlaceAccount account = _claim(1, alice);
        uint256 initialState = account.state();
        uint256 initialEpoch = c.ownershipEpoch(1);
        bytes32 hash = keccak256("external challenge");
        bytes memory sig = _sig(ALICE_KEY, account.validationDigest(hash));
        require(account.isValidSignature(hash, sig) == 0x1626ba7e, "valid 1271");
        require(account.isValidSignature(keccak256("other challenge"), sig) == 0xffffffff, "wrong hash");
        require(
            account.isValidSigner(alice, abi.encode(c.ownershipEpoch(1)))
                == IERC6551PlaceAccount.isValidSigner.selector,
            "signer"
        );
        require(account.isValidSigner(alice, abi.encode(uint256(1))) == bytes4(0), "stale context");
        require(account.isValidSigner(bob, abi.encode(c.ownershipEpoch(1))) == bytes4(0), "wrong signer");
        uint256 originalChain = block.chainid;
        vm.chainId(originalChain + 1);
        require(account.isValidSignature(hash, sig) == 0xffffffff, "wrong chain");
        require(account.owner() == address(0), "wrong-chain control");
        require(c.accountOf(1) == address(account), "stable prediction");
        vm.chainId(originalChain);
        vm.prank(alice);
        c.transferFrom(alice, bob, 1);
        require(account.state() != initialState, "transfer state");
        require(account.isValidSignature(hash, sig) == 0xffffffff, "old owner");
        vm.prank(bob);
        c.transferFrom(bob, alice, 1);
        require(account.state() != initialState, "away-back state");
        require(account.isValidSigner(alice, abi.encode(initialEpoch)) == bytes4(0), "away-back context");
        require(account.isValidSignature(hash, sig) == 0xffffffff, "away-back replay");
        require(c.claimantOf(1) == alice, "identity changed");
    }

    function testSignedExecuteReplayFundsAndFailure() public {
        PlaceAccount account = _claim(1, alice);
        uint256 initialState = account.state();
        PaymentTarget target = new PaymentTarget();
        vm.deal(address(this), 2 ether);
        (bool funded,) = address(account).call{value: 2 ether}("");
        require(funded && address(account).balance == 2 ether, "receive funds");
        bytes memory data = abi.encodeWithSelector(target.pay.selector);
        uint256 deadline = block.timestamp + 100;
        bytes memory sig = _sig(ALICE_KEY, account.executionDigest(address(target), 1 ether, data, deadline));
        account.executeWithSignature(address(target), 1 ether, data, deadline, sig);
        require(target.paid() == 1 ether && address(account).balance == 1 ether, "payment");
        require(account.nonce() == 1, "nonce");
        require(account.state() != initialState, "execution state");
        (bool replay,) = address(account)
            .call(
                abi.encodeWithSelector(
                    account.executeWithSignature.selector, address(target), 1 ether, data, deadline, sig
                )
            );
        require(!replay, "replayed signature");
        (bool failure,) = address(account)
            .call(
                abi.encodeWithSelector(
                    account.execute.selector, address(target), 0, abi.encodeWithSelector(target.fail.selector), uint8(0)
                )
            );
        require(!failure && account.nonce() == 1, "failure rolled back");
        vm.prank(alice);
        (bool targetFailed,) = address(account)
            .call(
                abi.encodeWithSelector(
                    account.execute.selector, address(target), 0, abi.encodeWithSelector(target.fail.selector), uint8(0)
                )
            );
        require(!targetFailed && account.nonce() == 1, "target revert");
        vm.prank(alice);
        account.execute(address(target), 0, data, 0);
        require(account.nonce() == 2, "direct nonce");
        vm.prank(alice);
        (bool delegateAllowed,) =
            address(account).call(abi.encodeWithSelector(account.execute.selector, address(target), 0, data, uint8(1)));
        require(!delegateAllowed && account.nonce() == 2, "delegatecall");
        vm.warp(deadline + 1);
        (bool expired,) = address(account)
            .call(
                abi.encodeWithSelector(account.executeWithSignature.selector, address(target), 0, data, deadline, sig)
            );
        require(!expired, "expired signature");
    }

    function testSignedExecutionCannotReplayAfterTransferBack() public {
        PlaceAccount account = _claim(1, alice);
        PaymentTarget target = new PaymentTarget();
        bytes memory data = abi.encodeWithSelector(target.pay.selector);
        uint256 deadline = block.timestamp + 100;
        bytes memory oldSignature = _sig(ALICE_KEY, account.executionDigest(address(target), 0, data, deadline));
        vm.prank(alice);
        c.transferFrom(alice, bob, 1);
        vm.prank(bob);
        c.transferFrom(bob, alice, 1);
        (bool replay,) = address(account)
            .call(
                abi.encodeWithSelector(
                    account.executeWithSignature.selector, address(target), 0, data, deadline, oldSignature
                )
            );
        require(!replay && account.nonce() == 0, "stale execution session");
        bytes memory freshSignature = _sig(ALICE_KEY, account.executionDigest(address(target), 0, data, deadline));
        account.executeWithSignature(address(target), 0, data, deadline, freshSignature);
        require(account.nonce() == 1, "fresh execution");
    }

    function testWrongAccountDomainAndNestedOwnerSignature() public {
        PlaceAccount a = _claim(1, alice);
        PlaceAccount b = _claim(2, alice);
        bytes32 hash = keccak256("same message");
        bytes memory sigA = _sig(ALICE_KEY, a.validationDigest(hash));
        require(b.isValidSignature(hash, sigA) == 0xffffffff, "wrong account/token domain");
        PaymentTarget target = new PaymentTarget();
        uint256 deadline = block.timestamp + 100;
        bytes memory execSigA = _sig(
            ALICE_KEY, a.executionDigest(address(target), 0, abi.encodeWithSelector(target.pay.selector), deadline)
        );
        (bool wrong,) = address(b)
            .call(
                abi.encodeWithSelector(
                    b.executeWithSignature.selector,
                    address(target),
                    0,
                    abi.encodeWithSelector(target.pay.selector),
                    deadline,
                    execSigA
                )
            );
        require(!wrong, "wrong account execution");

        vm.prank(alice);
        c.transferFrom(alice, address(b), 1);
        bytes memory nested = _sig(ALICE_KEY, b.validationDigest(a.validationDigest(hash)));
        require(a.isValidSignature(hash, nested) == 0x1626ba7e, "nested 1271 owner");
        bytes32 aExec = a.executionDigest(address(target), 0, abi.encodeWithSelector(target.pay.selector), deadline);
        bytes memory nestedExec = _sig(ALICE_KEY, b.validationDigest(aExec));
        a.executeWithSignature(address(target), 0, abi.encodeWithSelector(target.pay.selector), deadline, nestedExec);
        require(a.nonce() == 1, "nested signed execution");
    }

    function testContractOwnerAndDisabledControl() public {
        ContractSeatOwner contractOwner = new ContractSeatOwner(bob);
        PlaceAccount account = _claim(1, alice);
        vm.prank(alice);
        c.transferFrom(alice, address(contractOwner), 1);
        bytes32 hash = keccak256("contract owner message");
        bytes memory sig = _sig(BOB_KEY, account.validationDigest(hash));
        require(account.isValidSignature(hash, sig) == 0x1626ba7e, "contract 1271");
        PaymentTarget target = new PaymentTarget();
        contractOwner.callAccount(account, address(target), 0, abi.encodeWithSelector(target.pay.selector));
        require(account.nonce() == 1, "contract direct execution");
        uint256 deadline = block.timestamp + 10;
        bytes memory execSig = _sig(
            BOB_KEY, account.executionDigest(address(target), 0, abi.encodeWithSelector(target.pay.selector), deadline)
        );
        account.executeWithSignature(address(target), 0, abi.encodeWithSelector(target.pay.selector), deadline, execSig);
        require(account.nonce() == 2, "contract signed execution");
        vm.prank(address(contractOwner));
        c.disable(1);
        require(account.owner() == address(0), "disabled owner");
        require(account.isValidSignature(hash, sig) == 0xffffffff, "disabled 1271");
        (bool ok,) = address(account)
            .call(
                abi.encodeWithSelector(
                    account.executeWithSignature.selector,
                    address(target),
                    0,
                    abi.encodeWithSelector(target.pay.selector),
                    deadline,
                    execSig
                )
            );
        require(!ok, "disabled execution");
    }

    function testActivationBeforeReceiverCallbackAndSelfCycle() public {
        CallbackProbe probe = new CallbackProbe(c);
        c.mintUnbound(1, alice);
        vm.prank(alice);
        c.claim(1, address(probe));
        require(probe.sawActivated() && probe.selfTransferRejected(), "callback ordering");
        require(c.ownerOf(1) == address(probe), "callback changed owner");
        c.mintUnbound(2, bob);
        vm.prank(bob);
        (bool ok,) = address(c).call(abi.encodeWithSelector(c.claim.selector, 2, c.accountOf(2)));
        require(!ok && !c.isAccountActive(2), "predicted self recipient");
    }

    function testDirectAndNestedCycles() public {
        PlaceAccount a = _claim(1, alice);
        PlaceAccount b = _claim(2, bob);
        c.mintUnbound(3, alice);
        vm.prank(alice);
        c.claim(3, alice);
        PlaceAccount d = PlaceAccount(payable(c.accountOf(3)));
        vm.prank(alice);
        (bool direct,) = address(c).call(abi.encodeWithSelector(c.transferFrom.selector, alice, address(a), 1));
        require(!direct, "self cycle");
        vm.prank(alice);
        c.transferFrom(alice, address(b), 1);
        vm.prank(bob);
        (bool twoNode,) = address(c).call(abi.encodeWithSelector(c.transferFrom.selector, bob, address(a), 2));
        require(!twoNode, "two-node cycle");
        vm.prank(bob);
        c.transferFrom(bob, address(d), 2);
        vm.prank(alice);
        (bool threeNode,) = address(c).call(abi.encodeWithSelector(c.transferFrom.selector, alice, address(a), 3));
        require(!threeNode, "three-node cycle");
    }

    function testCycleAcrossCollections() public {
        PlaceCollectionHarness other = new PlaceCollectionHarness();
        PlaceAccount a = _claim(1, alice);
        other.mintUnbound(2, bob);
        vm.prank(bob);
        other.claim(2, bob);
        address b = other.accountOf(2);
        vm.prank(alice);
        c.transferFrom(alice, b, 1);
        vm.prank(bob);
        (bool cycle,) = address(other).call(abi.encodeWithSelector(other.transferFrom.selector, bob, address(a), 2));
        require(!cycle, "cross-collection cycle");
    }

    function testFactoryAuthorizationSingleActivationAndUnavailableRecipient() public {
        (bool deployed,) = address(c.accountFactory()).call(abi.encodeWithSignature("deploy(uint256)", 1));
        require(!deployed && c.accountOf(1).code.length == 0, "unauthorized factory deployment");
        PlaceAccount a = _claim(1, alice);
        PlaceAccount b = _claim(2, bob);
        (bool again,) = address(c).call(abi.encodeWithSelector(c.activateAgain.selector, 1));
        require(!again && address(a).code.length != 0, "double activation");
        vm.prank(alice);
        (bool replayClaim,) = address(c).call(abi.encodeWithSelector(c.claim.selector, 1, alice));
        require(!replayClaim, "claim replay");
        vm.prank(bob);
        c.disable(2);
        vm.prank(alice);
        (bool sentToDisabled,) = address(c).call(abi.encodeWithSelector(c.transferFrom.selector, alice, address(b), 1));
        require(!sentToDisabled && c.ownerOf(1) == alice, "disabled nested recipient");
    }

    function testWrongChainCannotActivate() public {
        c.mintUnbound(1, alice);
        address prediction = c.accountOf(1);
        uint256 originalChain = block.chainid;
        vm.chainId(originalChain + 1);
        vm.prank(alice);
        (bool activated,) = address(c).call(abi.encodeWithSelector(c.claim.selector, 1, alice));
        require(!activated && c.claimantOf(1) == address(0), "fork activation");
        require(c.accountOf(1) == prediction, "prediction changed");
        vm.chainId(originalChain);
        vm.prank(alice);
        c.claim(1, alice);
        require(c.isAccountActive(1), "original chain activation");
    }
}
