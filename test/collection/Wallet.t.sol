// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Fixture} from "./Place.t.sol";
import {Place} from "../../src/Place.sol";
import {PlaceAccount} from "../../src/accounts/PlaceAccount.sol";
import {PlaceAccounts} from "../../src/accounts/PlaceAccounts.sol";

contract WalletTest is Fixture {
    function testPredictionAndCreator() public {
        bytes32 salt = keccak256(abi.encode("PST_PLACE_ACCOUNT_V1", block.chainid, address(p), uint256(61)));
        bytes32 initHash = keccak256(
            abi.encodePacked(type(PlaceAccount).creationCode, abi.encode(block.chainid, address(p), uint256(61), salt))
        );
        address predicted =
            address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(p), salt, initHash)))));
        require(vm.getNonce(address(p)) == 1 && p.accountOf(61) == predicted && p.accountSalt(61) == salt);
        require(!p.isAccountActive(61) && predicted.code.length == 0);
        take();
        require(p.isAccountActive(61) && p.accountOf(61) == predicted && !p.isAccountActive(62));
        PlaceAccount.Binding memory b = PlaceAccount(payable(predicted)).binding();
        require(b.creator == address(p) && b.collection == address(p) && b.implementation == predicted);
        require(
            b.provenance
                == keccak256(
                    abi.encode(
                        "PST_PLACE_ACCOUNT_V1",
                        block.chainid,
                        address(p),
                        uint256(61),
                        predicted,
                        address(p),
                        A,
                        A,
                        uint256(1),
                        block.number
                    )
                )
        );
    }

    function testOperatorCycles() public {
        p = new Place(pair(ROOT, leaf(B)), ROOT, F);
        bytes32[] memory proof = new bytes32[](1);
        proof[0] = leaf(B);
        vm.prank(A);
        p.claimIndividual(proof);
        proof[0] = ROOT;
        vm.prank(B);
        p.claimIndividual(proof);
        address first = p.accountOf(61);
        address second = p.accountOf(62);
        vm.prank(A);
        p.approve(C, 61);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 61, first));
        vm.prank(C);
        p.transferFrom(A, first, 61);
        require(p.getApproved(61) == C && p.ownershipEpoch(61) == 1);
        vm.prank(C);
        p.safeTransferFrom(A, second, 61);
        vm.prank(B);
        p.setApprovalForAll(C, true);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 62, first));
        vm.prank(C);
        p.safeTransferFrom(B, first, 62, hex"01");
        require(p.ownerOf(62) == B && p.ownershipEpoch(62) == 1 && p.balanceOf(first) == 0);
    }

    function testForeignCycle() public {
        take();
        Place other = new Place(leaf(B), ROOT, F);
        vm.prank(B);
        other.claimIndividual(empty);
        address first = p.accountOf(61);
        address second = other.accountOf(61);
        vm.prank(A);
        p.transferFrom(A, second, 61);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 61, first));
        vm.prank(B);
        other.safeTransferFrom(B, first, 61);
        require(other.ownerOf(61) == B && p.ownerOf(61) == second);
    }

    function sign(uint256 key, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function testAuthorityAfterResaleAndReturn() public {
        uint256 key = 12345;
        address seller = vm.addr(key);
        p = new Place(leaf(seller), ROOT, F);
        vm.prank(seller);
        p.claimIndividual(empty);
        PlaceAccount wallet = PlaceAccount(payable(p.accountOf(61)));
        vm.deal(address(wallet), 2);
        bytes32 hash = keccak256("place");
        uint256 deadline = block.timestamp + 1 days;
        bytes memory validation = sign(key, wallet.validationDigest(hash));
        bytes memory payment = sign(key, wallet.executionDigest(C, 1, "", deadline));
        require(wallet.isValidSignature(hash, validation) == 0x1626ba7e);
        vm.prank(seller);
        p.transferFrom(seller, B, 61);
        require(p.claimantOf(61) == seller && wallet.isValidSignature(hash, validation) == 0xffffffff);
        vm.expectRevert(PlaceAccount.NotCurrentOwner.selector);
        vm.prank(seller);
        wallet.execute(C, 1, "", 0);
        vm.expectRevert(PlaceAccount.InvalidSignature.selector);
        wallet.executeWithSignature(C, 1, "", deadline, payment);
        vm.prank(B);
        p.transferFrom(B, seller, 61);
        require(wallet.nonce() == 0 && p.ownershipEpoch(61) == 3 && wallet.owner() == seller);
        require(wallet.isValidSignature(hash, validation) == 0xffffffff);
        vm.expectRevert(PlaceAccount.InvalidSignature.selector);
        wallet.executeWithSignature(C, 1, "", deadline, payment);
        payment = sign(key, wallet.executionDigest(C, 1, "", deadline));
        wallet.executeWithSignature(C, 1, "", deadline, payment);
        vm.prank(seller);
        p.transferFrom(seller, B, 61);
        vm.prank(B);
        wallet.execute(C, 1, "", 0);
        require(C.balance == 2 && wallet.nonce() == 2 && wallet.activationClaimant() == seller);
    }

    function testFounderActivation() public {
        address predicted = p.accountOf(7);
        require(!p.isAccountActive(7) && predicted.code.length == 0);
        vm.expectRevert(Place.Unauthorized.selector);
        p.activateAccount(7);
        // Approval is not ownership, and nobody owns a pool's place yet.
        vm.prank(F);
        p.setApprovalForAll(C, true);
        vm.prank(C);
        vm.expectRevert(Place.Unauthorized.selector);
        p.activateAccount(7);
        vm.prank(F);
        vm.expectRevert(Place.Unauthorized.selector);
        p.activateAccount(61);
        vm.prank(F);
        require(p.activateAccount(7) == predicted);
        require(p.isAccountActive(7) && predicted.code.length != 0 && !p.isAccountActive(8));
        vm.prank(F);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.AccountAlreadyActive.selector, 7));
        p.activateAccount(7);

        PlaceAccount wallet = PlaceAccount(payable(predicted));
        require(wallet.owner() == F && wallet.activationOwner() == F && wallet.activationEpoch() == 1);
        require(wallet.activationClaimant() == address(0) && p.claimantOf(7) == address(0));
        require(p.ownerOf(7) == F && p.balanceOf(F) == 60 && p.nextIndividualId() == 61);
        vm.deal(predicted, 2);
        vm.prank(F);
        wallet.execute(C, 1, "", 0);
        vm.prank(F);
        p.transferFrom(F, B, 7);
        vm.prank(F);
        vm.expectRevert(PlaceAccount.NotCurrentOwner.selector);
        wallet.execute(C, 1, "", 0);
        vm.prank(B);
        wallet.execute(C, 1, "", 0);
        require(C.balance == 2 && wallet.owner() == B);
        // A claimed place already has its account.
        take();
        vm.prank(A);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.AccountAlreadyActive.selector, 61));
        p.activateAccount(61);
    }

    function testBuyerActivatesFounderPlace() public {
        vm.prank(F);
        p.transferFrom(F, B, 7);
        require(!p.isAccountActive(7));
        vm.prank(F);
        vm.expectRevert(Place.Unauthorized.selector);
        p.activateAccount(7);
        vm.prank(B);
        PlaceAccount wallet = PlaceAccount(payable(p.activateAccount(7)));
        require(p.isAccountActive(7) && wallet.owner() == B && wallet.activationEpoch() == 2);
    }

    function testFounderActivationNeedsDeploymentChain() public {
        vm.chainId(1);
        vm.prank(F);
        vm.expectRevert(PlaceAccounts.WrongAccountChain.selector);
        p.activateAccount(7);
    }

    /// No order of transfers may leave places owning each other, even before their accounts exist.
    function testFounderCyclesBeforeActivation() public {
        address first = p.accountOf(1);
        address second = p.accountOf(2);
        address third = p.accountOf(3);
        vm.startPrank(F);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 1, first));
        p.transferFrom(F, first, 1);
        p.transferFrom(F, second, 1);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 2, first));
        p.transferFrom(F, first, 2);
        p.transferFrom(F, third, 2);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 3, first));
        p.transferFrom(F, first, 3);
        require(!p.isAccountActive(1) && !p.isAccountActive(2) && first.code.length == 0);
        // The holder of the outermost place can still open the chain from the outside in.
        p.activateAccount(3);
        PlaceAccount(payable(third)).execute(address(p), 0, abi.encodeCall(Place.activateAccount, (2)), 0);
        bytes memory inner =
            abi.encodeCall(PlaceAccount.execute, (address(p), 0, abi.encodeCall(Place.activateAccount, (1)), 0));
        PlaceAccount(payable(third)).execute(second, 0, inner, 0);
        vm.stopPrank();
        require(p.isAccountActive(1) && p.isAccountActive(2) && p.isAccountActive(3));
        require(PlaceAccount(payable(first)).owner() == second);
    }

    function testClaimedAndFounderCycle() public {
        take();
        address seven = p.accountOf(7);
        address claimedAccount = p.accountOf(61);
        vm.prank(F);
        p.transferFrom(F, claimedAccount, 7);
        vm.prank(A);
        vm.expectRevert(abi.encodeWithSelector(PlaceAccounts.InvalidAccountRecipient.selector, 61, seven));
        p.transferFrom(A, seven, 61);
        require(p.ownerOf(61) == A);
    }
}
