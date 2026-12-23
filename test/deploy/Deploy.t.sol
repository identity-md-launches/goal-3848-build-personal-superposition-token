// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Place} from "../../src/Place.sol";
import {SepoliaRehearsal, RehearsalFactory} from "../../script/Sepolia.s.sol";

interface DeployVm {
    function chainId(uint256) external;
    function prank(address) external;
    function expectRevert() external;
    function expectRevert(bytes calldata) external;
    function expectEmit(address) external;
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
    function computeCreate2Address(bytes32, bytes32, address) external pure returns (address);
}

contract DeployRehearsalTest {
    DeployVm constant vm = DeployVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant TREASURY = 0x4e0fA57Bde726079356537E2F34d671E9F41ADbc;
    bytes32 constant ROOT = 0x2d28386345be0603e2ca44176202d283b31533202b8070b80db670540dea8bb8;

    event ConsecutiveTransfer(
        uint256 indexed fromTokenId, uint256 toTokenId, address indexed fromAddress, address indexed toAddress
    );

    SepoliaRehearsal r;
    RehearsalFactory factory;

    function setUp() public {
        vm.chainId(11155111);
        r = new SepoliaRehearsal();
        factory = new RehearsalFactory();
    }

    function testGuardAcceptsSepoliaSingleton() public view {
        require(ROOT == keccak256(abi.encodePacked(TREASURY)) && r.ROOT() == ROOT && r.TREASURY() == TREASURY);
        r.guard(ROOT, ROOT, TREASURY);
    }

    function testWrongChainRejectsEveryRoute() public {
        uint256[4] memory chains = [uint256(1), 31337, 8453, 11155110];
        for (uint256 i; i < chains.length; ++i) {
            vm.chainId(chains[i]);
            bytes memory err = abi.encodeWithSelector(SepoliaRehearsal.WrongChain.selector, chains[i]);
            vm.expectRevert(err);
            r.guard(ROOT, ROOT, TREASURY);
            vm.expectRevert(err);
            r.deployDirect(ROOT, ROOT, TREASURY);
            vm.expectRevert(err);
            r.deployViaFactory(factory, ROOT, ROOT, TREASURY);
            vm.expectRevert(err);
            r.run();
        }
    }

    function testWrongRootRejectsEveryRoute() public {
        bytes32[4] memory roots =
            [bytes32(0), ROOT ^ bytes32(uint256(1)), keccak256(abi.encodePacked(address(this))), keccak256("root")];
        for (uint256 i; i < roots.length; ++i) {
            rejectRoot(roots[i]);
        }
    }

    function testFuzzWrongRoot(bytes32 root_) public {
        if (root_ != ROOT) rejectRoot(root_);
    }

    /// The zero root yields WrongRoot, not Place.InvalidRoot, so the guard runs before construction.
    function rejectRoot(bytes32 root_) private {
        bytes memory err = abi.encodeWithSelector(SepoliaRehearsal.WrongRoot.selector, root_);
        vm.expectRevert(err);
        r.deployDirect(root_, ROOT, TREASURY);
        vm.expectRevert(err);
        r.deployViaFactory(factory, root_, ROOT, TREASURY);
        vm.expectRevert(err);
        r.deployDirect(ROOT, root_, TREASURY);
        vm.expectRevert(err);
        r.deployViaFactory(factory, ROOT, root_, TREASURY);
    }

    function testFuzzWrongFounder(address founder_) public {
        if (founder_ == TREASURY) return;
        bytes memory err = abi.encodeWithSelector(SepoliaRehearsal.WrongFounder.selector, founder_);
        vm.expectRevert(err);
        r.deployDirect(ROOT, ROOT, founder_);
        vm.expectRevert(err);
        r.deployViaFactory(factory, ROOT, ROOT, founder_);
    }

    function testDirectCreation() public {
        address expected = vm.computeCreateAddress(address(r), vm.getNonce(address(r)));
        vm.expectEmit(expected);
        emit ConsecutiveTransfer(1, 60, address(0), TREASURY);
        vm.expectEmit(expected);
        emit ConsecutiveTransfer(61, 3000, address(0), expected);
        Place p = r.deployDirect(ROOT, ROOT, TREASURY);
        require(address(p) == expected);
        checkInitialState(p, address(r));
    }

    function testSimulatedFactoryCreation() public {
        address expected =
            vm.computeCreate2Address(r.REHEARSAL_SALT(), keccak256(r.initCode(ROOT, ROOT, TREASURY)), address(factory));
        require(expected.code.length == 0);
        vm.expectEmit(expected);
        emit ConsecutiveTransfer(1, 60, address(0), TREASURY);
        vm.expectEmit(expected);
        emit ConsecutiveTransfer(61, 3000, address(0), expected);
        Place p = r.deployViaFactory(factory, ROOT, ROOT, TREASURY);
        require(address(p) == expected);
        checkInitialState(p, address(factory));
        require(p.balanceOf(address(r)) == 0);
        // One deployment per salt and init code.
        // A colliding CREATE2 burns the gas it is given, so bound it.
        vm.expectRevert(abi.encodeWithSelector(RehearsalFactory.CreationFailed.selector));
        r.deployViaFactory{gas: 3_000_000}(factory, ROOT, ROOT, TREASURY);
    }

    function testFactoryBubblesConstructorRevert() public {
        bytes memory code = r.initCode(bytes32(0), ROOT, TREASURY);
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidRoot.selector));
        factory.deploy(bytes32(0), code);
        code = r.initCode(ROOT, bytes32(0), TREASURY);
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidRoot.selector));
        factory.deploy(bytes32(0), code);
        code = r.initCode(ROOT, ROOT, address(0));
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidAddress.selector));
        factory.deploy(bytes32(0), code);
    }

    function testRunEstimatesBothRoutes() public {
        (SepoliaRehearsal.Estimate memory d, SepoliaRehearsal.Estimate memory f) = r.run();
        require(d.initCodeBytes == r.initCode(ROOT, ROOT, TREASURY).length && d.initCodeBytes == f.initCodeBytes);
        require(d.runtimeBytes == f.runtimeBytes && d.runtimeBytes > 0);
        require(d.runtimeBytes <= 24576 && d.initCodeBytes <= 49152, "code size limit");
        require(d.transactionGas == d.createGas + d.intrinsicGas && d.createGas > 200 * d.runtimeBytes);
        require(f.transactionGas == f.createGas + f.intrinsicGas && f.createGas > 200 * f.runtimeBytes);
        // EIP-7825 per-transaction cap.
        require(d.transactionGas < 16_777_216 && f.transactionGas < 16_777_216, "gas cap");
    }

    function testRehearsedCollectionAcceptsOnlyTheMember() public {
        Place p = r.deployViaFactory(factory, ROOT, ROOT, TREASURY);
        bytes32[] memory proof = new bytes32[](0);
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidProof.selector));
        p.claimIndividual(proof);
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidProof.selector));
        p.claimOrganisation(proof);
        vm.prank(TREASURY);
        require(p.claimIndividual(proof) == 61 && p.ownerOf(61) == TREASURY && p.claimedIndividual(TREASURY));
        vm.prank(TREASURY);
        require(p.claimOrganisation(proof) == 1531 && p.ownerOf(1531) == TREASURY && p.claimedOrganisation(TREASURY));
        require(p.balanceOf(TREASURY) == 62);
    }

    function checkInitialState(Place p, address creator) private {
        require(p.individualsRoot() == ROOT && p.organisationsRoot() == ROOT && p.founder() == TREASURY);
        require(p.totalSupply() == 3000 && p.nextIndividualId() == 61 && p.nextOrganisationId() == 1531);
        require(p.balanceOf(address(p)) == 2940);
        require(p.balanceOf(creator) == 0 && p.balanceOf(TREASURY) == 60);
        for (uint256 id = 1; id <= 3000; ++id) {
            require(p.ownerOf(id) == (id <= 60 ? TREASURY : address(p)));
        }
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidId.selector));
        p.ownerOf(0);
        vm.expectRevert(abi.encodeWithSelector(Place.InvalidId.selector));
        p.ownerOf(3001);

        require(!p.claimedIndividual(TREASURY) && !p.claimedOrganisation(TREASURY));
        require(p.claimantOf(1) == address(0) && p.claimantOf(3000) == address(0));
        require(p.ownershipEpoch(1) == 1 && p.ownershipEpoch(61) == 0 && p.ownershipEpoch(3000) == 0);
        bytes32[] memory proof = new bytes32[](0);
        require(p.isIndividual(TREASURY, proof) && p.isOrganisation(TREASURY, proof));
        require(!p.isIndividual(creator, proof) && !p.isOrganisation(creator, proof));

        require(p.treasury() == TREASURY);
        uint256[5] memory prices = [uint256(0), 49, 50, 12_345, 1 ether];
        for (uint256 i; i < prices.length; ++i) {
            (address to, uint256 amount) = p.royaltyInfo(1, prices[i]);
            require(to == TREASURY && amount == prices[i] * 200 / 10_000);
        }
    }
}
