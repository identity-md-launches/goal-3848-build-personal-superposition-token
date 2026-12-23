// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Place, IPlaceReceiver} from "../../src/Place.sol";

import {PlaceAccount} from "../../src/accounts/PlaceAccount.sol";
import {PlaceAccounts} from "../../src/accounts/PlaceAccounts.sol";

interface Vm {
    function pauseGasMetering() external;
    function resumeGasMetering() external;
    function expectRevert(bytes calldata) external;
    function addr(uint256) external returns (address);
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
    function deal(address, uint256) external;
    function chainId(uint256) external;
    function toString(address) external pure returns (string memory);
    function toLowercase(string calldata) external pure returns (string memory);
    function toBase64(bytes calldata) external pure returns (string memory);
}

abstract contract Fixture {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant A = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;
    address constant B = address(0xb01);
    address constant C = address(0xc01);
    address constant F = address(0xf01);
    bytes32 constant ROOT = 0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8;
    Place p;
    bytes32[] empty;

    function setUp() public {
        vm.chainId(11155111);
        p = new Place(ROOT, ROOT, F);
    }

    function leaf(address a) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(a));
    }

    function pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(bytes.concat(a, b)) : keccak256(bytes.concat(b, a));
    }

    function take() internal {
        vm.prank(A);
        require(p.claimIndividual(empty) == 61);
    }
}

contract PlaceTest is Fixture {
    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event Claimed(address indexed account, uint256 indexed id);
    event ConsecutiveTransfer(uint256 indexed first, uint256 last, address indexed from, address indexed to);

    function testConstructorRefusals() public {
        vm.expectRevert(Place.InvalidRoot.selector);
        new Place(0, ROOT, F);
        vm.expectRevert(Place.InvalidRoot.selector);
        new Place(ROOT, 0, F);
        vm.expectRevert(Place.InvalidAddress.selector);
        new Place(ROOT, ROOT, address(0));
        address self = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(Place.InvalidAddress.selector);
        new Place(ROOT, ROOT, self);
    }

    function testDeployment() public {
        address expected = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectEmit(true, true, true, true);
        emit ConsecutiveTransfer(1, 60, address(0), F);
        vm.expectEmit(true, true, true, true);
        emit ConsecutiveTransfer(61, 3000, address(0), expected);
        Place q = new Place(ROOT, leaf(B), F);
        require(q.individualsRoot() == ROOT && q.organisationsRoot() == leaf(B) && q.founder() == F);
        require(q.nextIndividualId() == 61 && q.nextOrganisationId() == 1531);
        require(q.totalSupply() == 3000 && q.balanceOf(F) == 60 && q.balanceOf(address(q)) == 2940);
        for (uint256 i = 1; i <= 3000; ++i) {
            require(q.ownerOf(i) == (i <= 60 ? F : address(q)));
            require(q.claimantOf(i) == address(0) && q.ownershipEpoch(i) == (i <= 60 ? 1 : 0));
        }
        vm.expectRevert(Place.InvalidId.selector);
        q.ownerOf(0);
        vm.expectRevert(Place.InvalidId.selector);
        q.ownerOf(3001);
        vm.expectRevert(Place.InvalidId.selector);
        q.tokenURI(0);
        vm.expectRevert(Place.InvalidId.selector);
        q.tokenURI(3001);
        vm.expectRevert(Place.InvalidId.selector);
        q.receiptOf(0);
        vm.expectRevert(Place.InvalidId.selector);
        q.receiptOf(3001);
        vm.expectRevert(Place.InvalidId.selector);
        q.activateAccount(0);
        vm.expectRevert(Place.InvalidId.selector);
        q.activateAccount(3001);
        vm.expectRevert(Place.InvalidAddress.selector);
        q.balanceOf(address(0));
        require(
            q.supportsInterface(0x01ffc9a7) && q.supportsInterface(0x80ac58cd) && q.supportsInterface(0x5b5e139f)
                && q.supportsInterface(0x2a55205a) && !q.supportsInterface(0xffffffff)
        );
    }

    /// The Sepolia shape: one member of both trees takes one place from each pool.
    function testMemberOfBothGroups() public {
        require(ROOT == leaf(A) && p.isIndividual(A, empty) && p.isOrganisation(A, empty));
        vm.expectEmit(true, true, true, true);
        emit Transfer(address(p), A, 61);
        vm.expectEmit(true, true, false, true);
        emit Claimed(A, 61);
        take();
        require(p.claimedIndividual(A) && !p.claimedOrganisation(A) && p.nextOrganisationId() == 1531);
        require(p.claimantOf(61) == A && p.ownerOf(61) == A && p.ownershipEpoch(61) == 1);
        vm.expectEmit(true, true, true, true);
        emit Transfer(address(p), A, 1531);
        vm.expectEmit(true, true, false, true);
        emit Claimed(A, 1531);
        vm.prank(A);
        require(p.claimOrganisation(empty) == 1531);
        require(p.claimedOrganisation(A) && p.nextIndividualId() == 62 && p.nextOrganisationId() == 1532);
        require(p.claimantOf(1531) == A && p.ownerOf(1531) == A && p.ownershipEpoch(1531) == 1);
        require(p.balanceOf(A) == 2 && p.balanceOf(F) == 60 && p.balanceOf(address(p)) == 2938);
        vm.prank(A);
        vm.expectRevert(Place.AlreadyClaimed.selector);
        p.claimIndividual(empty);
        vm.prank(A);
        vm.expectRevert(Place.AlreadyClaimed.selector);
        p.claimOrganisation(empty);
    }

    function call(bool organisation, address who, bytes32[] memory proof) private returns (uint256) {
        vm.prank(who);
        return organisation ? p.claimOrganisation(proof) : p.claimIndividual(proof);
    }

    function refuse(bool organisation, address who, bytes32[] memory proof, bytes4 err) private {
        uint256 i = p.nextIndividualId();
        uint256 o = p.nextOrganisationId();
        uint256 held = p.balanceOf(address(p));
        vm.expectRevert(err);
        call(organisation, who, proof);
        require(p.nextIndividualId() == i && p.nextOrganisationId() == o && p.balanceOf(address(p)) == held);
    }

    function testIndividuals() public {
        checkGroup(false);
    }

    function testOrganisations() public {
        checkGroup(true);
    }

    /// The group's tree holds A and B, the other tree holds C and this contract's address.
    function checkGroup(bool organisation) private {
        bytes32 own = pair(ROOT, leaf(B));
        bytes32 other = pair(leaf(C), leaf(address(this)));
        p = organisation ? new Place(other, own, F) : new Place(own, other, F);
        uint256 first = organisation ? 1531 : 61;
        bytes32[] memory a = new bytes32[](1);
        bytes32[] memory b = new bytes32[](1);
        bytes32[] memory c = new bytes32[](1);
        a[0] = leaf(B);
        b[0] = ROOT;
        c[0] = leaf(address(this));
        require(organisation ? p.isOrganisation(A, a) : p.isIndividual(A, a));
        require(organisation ? !p.isIndividual(A, a) : !p.isOrganisation(A, a));

        // Invalid proofs: none, someone else's, a changed sibling, an outsider.
        refuse(organisation, A, empty, Place.InvalidProof.selector);
        refuse(organisation, B, a, Place.InvalidProof.selector);
        refuse(organisation, F, a, Place.InvalidProof.selector);
        a[0] ^= bytes32(uint256(1));
        refuse(organisation, A, a, Place.InvalidProof.selector);
        a[0] ^= bytes32(uint256(1));
        // A valid proof for one tree opens only that tree's pool.
        refuse(!organisation, A, a, Place.InvalidProof.selector);
        refuse(organisation, C, c, Place.InvalidProof.selector);

        require(call(organisation, A, a) == first);
        refuse(organisation, A, a, Place.AlreadyClaimed.selector);
        refuse(!organisation, A, a, Place.InvalidProof.selector);
        // Selling the place does not open a second claim.
        vm.prank(A);
        p.transferFrom(A, B, first);
        refuse(organisation, A, a, Place.AlreadyClaimed.selector);
        require(call(organisation, B, b) == first + 1);
        require(p.balanceOf(A) == 0 && p.balanceOf(B) == 2 && p.balanceOf(F) == 60);
        require(call(!organisation, C, c) == (organisation ? 61 : 1531));
        require(p.balanceOf(address(p)) == 2937);
    }

    function testRemovedInterface() public {
        string[5] memory old =
            ["merkleRoot()", "nextId()", "claimed(address)", "isAllowed(address,bytes32[])", "claim(bytes32[])"];
        for (uint256 i; i < 5; ++i) {
            (bool ok,) = address(p).call(abi.encodePacked(bytes4(keccak256(bytes(old[i]))), abi.encode(A, 64, 0)));
            require(!ok);
        }
    }

    function testFounderTransfersWithoutClaim() public {
        vm.prank(B);
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(F, B, 60);
        vm.expectEmit(true, true, true, true);
        emit Transfer(F, B, 60);
        vm.prank(F);
        p.transferFrom(F, B, 60);
        require(p.ownerOf(60) == B && p.balanceOf(F) == 59 && p.balanceOf(B) == 1);
        require(p.ownershipEpoch(60) == 2 && p.claimantOf(60) == address(0) && p.balanceOf(address(p)) == 2940);
        vm.prank(B);
        p.transferFrom(B, F, 60);
        require(p.ownerOf(60) == F && p.balanceOf(F) == 60 && p.ownershipEpoch(60) == 3);
    }

    function testPermissions() public {
        vm.prank(address(p));
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(address(p), B, 62);
        vm.expectRevert(Place.Unauthorized.selector);
        p.approve(B, 61);
        take();
        vm.prank(B);
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(A, B, 61);
        vm.prank(A);
        vm.expectRevert(Place.InvalidAddress.selector);
        p.transferFrom(A, address(p), 61);
        vm.prank(A);
        vm.expectRevert(Place.InvalidAddress.selector);
        p.transferFrom(A, address(0), 61);
        vm.prank(A);
        p.setApprovalForAll(B, true);
        vm.prank(B);
        p.approve(C, 61);
        vm.prank(A);
        p.setApprovalForAll(B, false);
        vm.prank(B);
        vm.expectRevert(Place.Unauthorized.selector);
        p.transferFrom(A, B, 61);
        vm.prank(C);
        p.transferFrom(A, B, 61);
        require(p.getApproved(61) == address(0));
    }

    function funds() internal view {
        require(A.balance == 1 ether && B.balance == 2 ether && C.balance == 3 ether && address(p).balance == 0);
    }

    function testFreeTransfers() public {
        vm.deal(A, 1 ether);
        vm.deal(B, 2 ether);
        vm.deal(C, 3 ether);
        take();
        funds();
        vm.expectEmit(true, true, true, true);
        emit Transfer(A, B, 61);
        vm.prank(A);
        p.transferFrom(A, B, 61);
        funds();
        vm.prank(B);
        p.safeTransferFrom(B, C, 61);
        funds();
        vm.prank(C);
        p.approve(B, 61);
        vm.prank(B);
        p.transferFrom(C, A, 61);
        funds();
        vm.prank(A);
        p.setApprovalForAll(C, true);
        vm.prank(C);
        p.safeTransferFrom(A, B, 61, hex"1234");
        funds();
        require(p.ownerOf(61) == B && p.ownershipEpoch(61) == 5 && p.getApproved(61) == address(0));
    }

    function testFuzzSupply(uint64 moves) public {
        take();
        address[3] memory users = [A, B, C];
        address owner = A;
        for (uint256 i = 0; i < 16; ++i) {
            address to = users[moves % 3];
            moves >>= 4;
            vm.prank(owner);
            p.transferFrom(owner, to, 61);
            owner = to;
            require(
                p.totalSupply() == 3000 && p.balanceOf(address(p)) == 2939 && p.balanceOf(F) == 60
                    && p.balanceOf(A) + p.balanceOf(B) + p.balanceOf(C) == 1
            );
            require(
                p.ownerOf(61) == owner && p.balanceOf(owner) == 1 && p.claimantOf(61) == A
                    && p.ownershipEpoch(61) == i + 2
            );
        }
    }

    function testFuzzRoyalty(uint256 id, uint256 price) public view {
        (address recipient, uint256 amount) = p.royaltyInfo(id, price);
        require(recipient == A && amount == price / 50);
        // Two percent, rounded down, without overflowing: price = 50 * amount + r, 0 <= r < 50.
        require(price - amount * 50 < 50);
        if (price <= type(uint256).max / 200) require(amount == price * 200 / 10_000);
    }

    function testRoyaltyEdges() public view {
        testFuzzRoyalty(1, 0);
        testFuzzRoyalty(61, 49);
        testFuzzRoyalty(1531, 50);
        testFuzzRoyalty(3000, 99);
        testFuzzRoyalty(3000, type(uint256).max);
    }
}

contract ReceiptTest is Fixture, IPlaceReceiver {
    bool accept;
    bool revealBinding;
    bool organisation;

    string constant A_KEY = '"0x4e0fa57bde726079356537e2f34d671e9f41adbc"';
    string constant B_KEY = '"0x0000000000000000000000000000000000000b01"';
    string constant F_KEY = '"0x0000000000000000000000000000000000000f01"';

    function first() private view returns (uint256) {
        return organisation ? 1531 : 61;
    }

    function claimHere() private returns (uint256) {
        return organisation ? p.claimOrganisation(empty) : p.claimIndividual(empty);
    }

    function claimedHere() private view returns (bool) {
        return organisation ? p.claimedOrganisation(address(this)) : p.claimedIndividual(address(this));
    }

    function token() external view returns (uint256, address, uint256) {
        require(revealBinding && p.ownerOf(61) == address(this));
        return (block.chainid, address(p), 61);
    }

    function testRecheckAtActivation() public {
        p = new Place(leaf(address(this)), ROOT, F);
        revealBinding = true;
        accept = true;
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 61, address(this)));
        p.claimIndividual(empty);
        require(!p.claimedIndividual(address(this)) && p.ownerOf(61) == address(p) && !p.isAccountActive(61));
    }

    function checkJson(uint256 id, string memory number, string memory holder, string memory key)
        private
        view
        returns (bytes32)
    {
        bytes memory json = abi.encodePacked(
            '{"id":',
            number,
            ',"chainId":11155111,"collection":"',
            vm.toLowercase(vm.toString(address(p))),
            '","name":"place #',
            number,
            '","tile_id":null,"holder_address":',
            holder,
            ',"words":null,"place_value":1,"bound_key":',
            key,
            "}"
        );
        require(
            keccak256(bytes(p.tokenURI(id)))
                == keccak256(bytes(string.concat("data:application/json;base64,", vm.toBase64(json))))
        );
        require(p.receiptOf(id) == sha256(json));
        return sha256(json);
    }

    function testIndividualReceipts() public {
        checkReceipts("61");
    }

    function testOrganisationReceipts() public {
        organisation = true;
        checkReceipts("1531");
    }

    function checkReceipts(string memory number) private {
        uint256 id = first();
        bytes32 held = checkJson(id, number, "null", "null");
        vm.prank(A);
        claimHere();
        bytes32 bound = checkJson(id, number, A_KEY, A_KEY);
        vm.prank(A);
        p.transferFrom(A, B, id);
        bytes32 sold = checkJson(id, number, B_KEY, A_KEY);
        require(held != bound && bound != sold && held != sold && p.claimantOf(id) == A);
        vm.prank(B);
        p.transferFrom(B, A, id);
        require(checkJson(id, number, A_KEY, A_KEY) == bound);
    }

    function testFounderReceipts() public {
        bytes32 deployed = checkJson(1, "1", F_KEY, "null");
        checkJson(60, "60", F_KEY, "null");
        checkJson(3000, "3000", "null", "null");
        vm.prank(F);
        p.activateAccount(1);
        require(checkJson(1, "1", F_KEY, "null") == deployed);
        vm.prank(F);
        p.transferFrom(F, B, 1);
        checkJson(1, "1", B_KEY, "null");
    }

    function testIndividualCallback() public {
        p = new Place(leaf(address(this)), ROOT, F);
        checkCallback();
    }

    function testOrganisationCallback() public {
        organisation = true;
        p = new Place(ROOT, leaf(address(this)), F);
        checkCallback();
    }

    function checkCallback() private {
        uint256 id = first();
        vm.expectRevert(Place.UnsafeReceiver.selector);
        claimHere();
        require(p.nextIndividualId() == 61 && p.nextOrganisationId() == 1531 && !claimedHere());
        require(
            p.claimantOf(id) == address(0) && p.ownershipEpoch(id) == 0 && p.balanceOf(address(p)) == 2940
                && p.ownerOf(id) == address(p)
        );
        require(!p.isAccountActive(id) && p.accountOf(id).code.length == 0 && p.balanceOf(B) == 0);
        accept = true;
        require(claimHere() == id);
        require(p.ownerOf(id) == B && p.claimantOf(id) == address(this) && p.ownershipEpoch(id) == 2);
        require(PlaceAccount(payable(p.accountOf(id))).owner() == B);
    }

    function onERC721Received(address operator, address from, uint256 id, bytes calldata data)
        external
        returns (bytes4)
    {
        require(
            msg.sender == address(p) && operator == address(this) && from == address(p) && id == first()
                && data.length == 0
        );
        require(p.ownerOf(id) == address(this) && claimedHere());
        // Neither pool can be entered from inside a claim on either.
        (bool success, bytes memory reason) = address(p).call(abi.encodeCall(Place.claimIndividual, (empty)));
        require(!success && bytes4(reason) == Place.ReentrantClaim.selector);
        (success, reason) = address(p).call(abi.encodeCall(Place.claimOrganisation, (empty)));
        require(!success && bytes4(reason) == Place.ReentrantClaim.selector);
        PlaceAccount wallet = PlaceAccount(payable(p.accountOf(id)));
        require(p.isAccountActive(id) && wallet.owner() == address(this));
        require(wallet.activationOwner() == address(this) && wallet.activationClaimant() == address(this));
        require(wallet.activationEpoch() == 1);
        p.transferFrom(address(this), B, id);
        return accept ? this.onERC721Received.selector : bytes4(0);
    }
}

contract ExhaustionTest is Fixture {
    function testIndividualsSellOut() public {
        checkSellOut(false);
    }

    function testOrganisationsSellOut() public {
        checkSellOut(true);
    }

    /// Fills one pool from a 2,048-member tree, then shows the other pool and the founder's places unchanged.
    function checkSellOut(bool organisation) private {
        bytes32[] memory tree = new bytes32[](4096);
        for (uint160 i = 2048; i < 4096; ++i) {
            tree[i] = leaf(address(i + 100000));
        }
        for (uint256 i = 2047; i > 0; --i) {
            tree[i] = pair(tree[2 * i], tree[2 * i + 1]);
        }
        p = organisation ? new Place(ROOT, tree[1], F) : new Place(tree[1], ROOT, F);
        uint256 start = organisation ? 1531 : 61;
        uint256 last = organisation ? 3000 : 1530;
        bytes32[] memory proof = new bytes32[](11);
        // The claims of a whole pool exceed the gas budget of a single Forge test.
        vm.pauseGasMetering();
        for (uint256 id = start; id <= last + 1; ++id) {
            uint256 index = 2048 + id - start;
            address user = address(uint160(index + 100000));
            for (uint256 j = 0; j < 11; ++j) {
                proof[j] = tree[index ^ 1];
                index >>= 1;
            }
            if (id > last) vm.expectRevert(Place.SoldOut.selector);
            vm.prank(user);
            uint256 got = organisation ? p.claimOrganisation(proof) : p.claimIndividual(proof);
            if (id > last) break;
            require(got == id && p.isAccountActive(id) && p.ownerOf(id) == user && p.balanceOf(user) == 1);
        }
        require((organisation ? p.nextOrganisationId() : p.nextIndividualId()) == last + 1);
        require((organisation ? p.nextIndividualId() : p.nextOrganisationId()) == (organisation ? 61 : 1531));
        require(p.balanceOf(address(p)) == 1470 && p.balanceOf(F) == 60);
        for (uint256 id = 1; id <= 3000; ++id) {
            if (id >= start && id <= last) continue;
            require(p.ownerOf(id) == (id <= 60 ? F : address(p)) && p.claimantOf(id) == address(0));
        }
        // The other pool still opens at its first place.
        vm.prank(A);
        require((organisation ? p.claimIndividual(empty) : p.claimOrganisation(empty)) == (organisation ? 61 : 1531));
        vm.resumeGasMetering();
    }
}
