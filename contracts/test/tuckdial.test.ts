import { expect } from "chai";
import { network } from "hardhat";

const { ethers, fhevm, networkHelpers } = await network.create();

const USD = 1_000_000n;
const TRANSFER = "confidentialTransfer(address,bytes32,bytes)";
const ZERO_HANDLE = ethers.ZeroHash;

async function setup() {
  const [deployer, alice, bob, signer, mallory] = await ethers.getSigners();
  const dollar = await ethers.deployContract("TestDollar");
  const token = await ethers.deployContract("ConfidentialTestDollar", [dollar.target]);
  const escrow = await ethers.deployContract("TuckdialEscrow", [token.target, signer.address]);

  const wrap = async (to: string, amount: bigint) => {
    await (await dollar.mint(deployer.address, amount)).wait();
    await (await dollar.approve(token.target, amount)).wait();
    await (await token.wrap(to, amount)).wait();
  };
  const read = (handle: string, user: { address: string }) =>
    handle === ZERO_HANDLE
      ? Promise.resolve(0n)
      : fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: token.target as string, userAddress: user.address });
  const balance = async (user: { address: string }) => read(await token.confidentialBalanceOf(user.address), user);
  const input = (value: bigint, contract: unknown, user: { address: string }) =>
    fhevm.helpers.encryptUint64({ value, contractAddress: contract as string, userAddress: user.address });
  const send = async (from: typeof alice, to: string, value: bigint) => {
    const enc = await input(value, token.target, from);
    await (await token.connect(from)[TRANSFER](to, enc.externalEuint64, enc.inputProof)).wait();
  };
  const deposit = async (from: typeof alice, value: bigint, lifetime = 3600) => {
    const id = ethers.hexlify(ethers.randomBytes(32));
    const expiry = (await networkHelpers.time.latest()) + lifetime;
    await (await token.connect(from).setOperator(escrow.target, expiry + 1000)).wait();
    const enc = await input(value, escrow.target, from);
    await (await escrow.connect(from).deposit(id, enc.externalEuint64, enc.inputProof, expiry)).wait();
    return { id, expiry };
  };

  return { deployer, alice, bob, signer, mallory, dollar, token, escrow, wrap, read, balance, send, deposit, input };
}

describe("tokens", () => {
  it("is a 6 decimal test token with capped mint", async () => {
    const { dollar, alice } = await setup();
    expect(await dollar.decimals()).to.equal(6n);
    expect(await dollar.name()).to.contain("Test");
    await expect(dollar.mint(alice.address, 10_001n * USD)).to.be.revertedWithCustomError(dollar, "MintTooLarge");
  });

  it("wraps into an encrypted balance only the owner can read", async () => {
    const { token, dollar, alice, bob, wrap, balance, read } = await setup();
    await wrap(alice.address, 100n * USD);
    expect(await balance(alice)).to.equal(100n * USD);
    expect(await dollar.balanceOf(token.target)).to.equal(100n * USD);
    await expect(read(await token.confidentialBalanceOf(alice.address), bob)).to.be.rejected;
  });

  it("transfers an encrypted amount", async () => {
    const { alice, bob, wrap, send, balance } = await setup();
    await wrap(alice.address, 100n * USD);
    await send(alice, bob.address, 30n * USD);
    expect(await balance(alice)).to.equal(70n * USD);
    expect(await balance(bob)).to.equal(30n * USD);
  });

  it("moves zero, without reverting, when the balance is too low", async () => {
    const { token, alice, bob, mallory, wrap, send, balance, read } = await setup();
    await wrap(alice.address, 10n * USD);
    await send(alice, bob.address, 11n * USD);
    const events = await token.queryFilter(token.filters.ConfidentialTransfer(alice.address, bob.address), -1);
    const moved = events[0]!.args.amount as string;
    expect(await read(moved, alice)).to.equal(0n);
    expect(await read(moved, bob)).to.equal(0n);
    await expect(read(moved, mallory)).to.be.rejected;
    expect(await balance(alice)).to.equal(10n * USD);
  });
});

describe("escrow", () => {
  it("records what arrived, readable by the sender only", async () => {
    const { escrow, alice, bob, signer, wrap, deposit, read, balance } = await setup();
    await wrap(alice.address, 100n * USD);
    const { id } = await deposit(alice, 25n * USD);
    const { amount } = await escrow.getClaim(id);
    expect(await read(amount, alice)).to.equal(25n * USD);
    await expect(read(amount, bob)).to.be.rejected;
    await expect(read(amount, signer)).to.be.rejected;
    expect(await balance(alice)).to.equal(75n * USD);
  });

  it("records zero when the sender cannot pay", async () => {
    const { escrow, alice, wrap, deposit, read } = await setup();
    await wrap(alice.address, 5n * USD);
    const { id } = await deposit(alice, 25n * USD);
    expect(await read((await escrow.getClaim(id)).amount, alice)).to.equal(0n);
  });

  it("releases to the chosen wallet once", async () => {
    const { escrow, alice, bob, signer, wrap, deposit, balance } = await setup();
    await wrap(alice.address, 100n * USD);
    const { id } = await deposit(alice, 25n * USD);
    await (await escrow.connect(signer).release(id, bob.address)).wait();
    expect(await balance(bob)).to.equal(25n * USD);
    await expect(escrow.connect(signer).release(id, bob.address)).to.be.revertedWithCustomError(escrow, "ClaimNotOpen");
  });

  it("rejects wrongful claims and duplicate IDs", async () => {
    const { escrow, alice, signer, mallory, wrap, deposit, input } = await setup();
    await wrap(alice.address, 100n * USD);
    const { id, expiry } = await deposit(alice, 25n * USD);
    for (const caller of [mallory, alice]) {
      await expect(escrow.connect(caller).release(id, caller.address)).to.be.revertedWithCustomError(escrow, "NotClaimSigner");
    }
    await expect(escrow.connect(signer).release(ethers.id("nope"), mallory.address)).to.be.revertedWithCustomError(
      escrow,
      "ClaimNotOpen",
    );
    const enc = await input(1n, escrow.target, alice);
    await expect(
      escrow.connect(alice).deposit(id, enc.externalEuint64, enc.inputProof, expiry),
    ).to.be.revertedWithCustomError(escrow, "ClaimExists");
  });

  it("refunds only after expiry, only to the sender", async () => {
    const { escrow, alice, signer, mallory, wrap, deposit, balance } = await setup();
    await wrap(alice.address, 100n * USD);
    const { id, expiry } = await deposit(alice, 25n * USD);
    await expect(escrow.connect(alice).refund(id)).to.be.revertedWithCustomError(escrow, "NotExpired");
    await networkHelpers.time.increaseTo(expiry);
    await expect(escrow.connect(signer).release(id, mallory.address)).to.be.revertedWithCustomError(escrow, "Expired");
    await (await escrow.connect(mallory).refund(id)).wait();
    expect(await balance(alice)).to.equal(100n * USD);
    await expect(escrow.refund(id)).to.be.revertedWithCustomError(escrow, "ClaimNotOpen");
  });
});
