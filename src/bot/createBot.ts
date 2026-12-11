import mineflayer, { type Bot } from 'mineflayer';
import minecraftData, { type IndexedData } from 'minecraft-data';
import pathfinderPkg from 'mineflayer-pathfinder';
import collectBlockPkg from 'mineflayer-collectblock';
import pvpPkg from 'mineflayer-pvp';
import toolPkg from 'mineflayer-tool';
import type { Config } from '../config.js';

const { pathfinder, Movements } = pathfinderPkg;

export interface AgentBot {
  bot: Bot;
  mcData: IndexedData;
}

export function configureMovements(bot: Bot, mcData: IndexedData): InstanceType<typeof Movements> {
  const m = new Movements(bot);
  m.allowSprinting = true;
  m.canDig = true;
  m.allow1by1towers = true;
  m.allowParkour = true;
  m.maxDropDown = 3; // drops of 4+ blocks cause fall damage
  // Defaults treat water like land and allow jumping into it from any height, so routes run along
  // lake and sea floors, where the bot drowns. Swim only when there is no reasonable dry route.
  (m as unknown as { liquidCost: number }).liquidCost = 12; // present in the JS, missing from the typings
  m.infiniteLiquidDropdownDistance = false;
  // Throwaway blocks only: cobblestone and cobbled deepslate are needed for tools and furnaces, and
  // the pathfinder would happily tower with the 3 cobblestone meant for a stone pickaxe.
  m.scafoldingBlocks = ['dirt', 'netherrack', 'andesite', 'diorite', 'granite', 'tuff']
    .map((n) => mcData.itemsByName[n]?.id)
    .filter((id): id is number => id !== undefined);
  for (const name of ['crafting_table', 'furnace', 'chest', 'barrel', 'blast_furnace']) {
    const id = mcData.blocksByName[name]?.id;
    if (id !== undefined) m.blocksCantBreak.add(id);
  }
  bot.pathfinder.setMovements(m);
  bot.pathfinder.thinkTimeout = 10_000;
  bot.collectBlock.movements = m;
  // mineflayer-pvp otherwise installs its own default Movements on every attack, undoing all of the above.
  if (bot.pvp) bot.pvp.movements = m;
  return m;
}

export async function createAgentBot(config: Config): Promise<AgentBot> {
  const bot = mineflayer.createBot({
    host: config.mc.host,
    port: config.mc.port,
    username: config.mc.username,
    auth: 'offline',
    ...(config.mc.version ? { version: config.mc.version } : {}),
    checkTimeoutInterval: 60_000,
  });
  bot.loadPlugin(pathfinder);
  bot.loadPlugin(toolPkg.plugin);
  bot.loadPlugin(collectBlockPkg.plugin);
  bot.loadPlugin(pvpPkg.plugin);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('Timed out after 60s waiting to spawn')), 60_000);
    const fail = (err: Error) => {
      clearTimeout(timer);
      bot.removeListener('spawn', ok);
      reject(err);
    };
    const ok = () => {
      clearTimeout(timer);
      bot.removeListener('error', onError);
      bot.removeListener('kicked', onKicked);
      bot.removeListener('end', onEnd);
      resolve();
    };
    const onError = (err: Error) => fail(new Error(`Could not connect to ${config.mc.host}:${config.mc.port}: ${err.message}`));
    const onKicked = (reason: unknown) => fail(new Error(`Kicked by server: ${JSON.stringify(reason)}`));
    const onEnd = (reason: string) => fail(new Error(`Connection closed before spawning: ${reason}`));
    bot.once('spawn', ok);
    bot.once('error', onError);
    bot.once('kicked', onKicked);
    bot.once('end', onEnd);
  });

  const mcData = minecraftData(bot.version);
  configureMovements(bot, mcData);
  await bot.waitForChunksToLoad();
  return { bot, mcData };
}
