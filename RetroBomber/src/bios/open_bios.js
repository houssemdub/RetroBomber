// Open-source Neo Geo System BIOS loader (neopen.sp1 mapped at $C00000-$C1FFFF).
import { NEOPEN_BIOS_B64 } from "./neopen_bios.js";
import { decodeBase64, swab16 } from "../rom/zip_loader.js";

export class OpenNeoBios {
  constructor() {
    this.rom = swab16(decodeBase64(NEOPEN_BIOS_B64));
  }

  getBytes() {
    return this.rom;
  }

  // Default MVS SRAM header / settings if SRAM is blank
  initSramDefaults(sram) {
    // Magic/checksum or soft-DIPs are initialized by neopen.sp1 on first boot
    // Ensure MVS mode & US/Export region defaults in SRAM if uninitialized
    if (sram[0x003E] === 0 && sram[0x003F] === 0) {
      sram[0x003E] = 0x01; // MVS
      sram[0x003F] = 0x01; // US/Export
    }
  }
}
