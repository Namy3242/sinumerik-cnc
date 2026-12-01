'use strict';

// Parameter names of SINUMERIK machining cycles, in call order.
//
// Only cycles whose parameter lists have been verified against the
// official Siemens programming manual are listed here. Do not add a
// cycle from memory: check the manual first, then append the entry.
//
// The lists below follow the Syntax given in the SINUMERIK ONE
// "NC Programming" Programming Manual, 06/2019, section 3.23
// ("Programming cycles externally"). That syntax is the full call
// interface of each cycle, including the trailing mode parameters
// (_GMODE, _DMODE, _AMODE and friends) that the control's cycle
// editor appends when it generates a call; hand-written calls
// simply stop earlier. Up to 0.5.x, CYCLE81/82/83 were listed in
// their shorter legacy (840D) form; they are now listed in this
// manual's form too — the leading parameters are unchanged, and
// CYCLE83's seventh parameter is spelled _DAM here, as in the
// manual.
//
// To support another cycle, add one line:
//   CYCLE99: ['PARAM1', 'PARAM2', ...],
const CYCLES = {
	// --- Drilling (manual 3.23.1) ---
	CYCLE78: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_ADPR', '_FDPR', '_LDPR', '_DIAM',
		'_PIT', '_PITA', '_DAM', '_MDEP', '_VARI', '_CDIR', '_GE', '_FFD',
		'_FRDP', '_FFR', '_FFP2', '_FFA', '_PITM', '_PTAB', '_PTABA',
		'_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE81: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'DTB', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE82: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'DTB', '_GMODE', '_DMODE',
		'_AMODE', '_VARI', 'S_ZA', 'S_FA', 'S_ZD', 'S_FD'
	],
	CYCLE83: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'FDEP', 'FDPR', '_DAM', 'DTB',
		'DTS', 'FRF', 'VARI', '_AXN', '_MDEP', '_VRT', '_DTD', '_DIS1',
		'_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE830: [
		'RTP', 'RFP', 'SDIS', '_DP', 'FDEP', '_DAM', 'DTB', 'DTS', 'FRF',
		'VARI', '_MDEP', '_VRT', '_DTD', '_DIS1', 'S_FP', 'S_SDAC2', 'S_SV2',
		'S_FB', '_SDAC', '_SV1', 'S_SPOS', 'S_ZA', 'S_FA', 'S_ZP', 'S_FS',
		'S_ZS1', 'S_ZS2', 'S_N', 'S_ZD', 'S_FD', 'S_FR', 'S_SDAC3', 'S_SV3',
		'S_CON', 'S_COFF', '_GMODE', '_DMODE', '_AMODE', 'S_AMODE2',
		'S_AMODE3', 'S_ZPV'
	],
	CYCLE84: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'DTB', 'SDAC', 'MPIT', 'PIT',
		'POSS', 'SST', 'SST1', '_AXN', '_PITA', '_TECHNO', '_VARI', '_DAM',
		'_VRT', '_PITM', '_PTAB', '_PTABA', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE840: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'DTB', 'SDR', 'SDAC', 'ENC',
		'MPIT', 'PIT', '_AXN', '_PITA', '_TECHNO', '_PITM', '_PTAB',
		'_PTABA', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE85: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'DTB', 'FFR', 'RFF', '_GMODE',
		'_DMODE', '_AMODE'
	],
	CYCLE86: [
		'RTP', 'RFP', 'SDIS', 'DP', 'DPR', 'DTB', 'SDIR', 'RPA', 'RPO',
		'RPAP', 'POSS', '_GMODE', '_DMODE', '_AMODE'
	],

	// --- Position patterns (manual 3.23.1) ---
	CYCLE801: [
		'_SPCA', '_SPCO', '_STA', '_DIS1', '_DIS2', '_NUM1', '_NUM2',
		'_VARI', '_UMODE', '_ANG1', '_ANG2', '_HIDE', '_NSP', '_DMODE'
	],
	CYCLE802: [
		'_XA', '_YA', '_X0', '_Y0', '_X1', '_Y1', '_X2', '_Y2', '_X3',
		'_Y3', '_X4', '_Y4', '_X5', '_Y5', '_X6', '_Y6', '_X7', '_Y7',
		'_X8', '_Y8', '_VARI', '_UMODE', '_DMODE', 'S_ABA', 'S_AB0',
		'S_AB1', 'S_AB2', 'S_AB3', 'S_AB4', 'S_AB5', 'S_AB6', 'S_AB7',
		'S_AB8'
	],
	HOLES1: [
		'SPCA', 'SPCO', 'STA1', 'FDIS', 'DBH', 'NUM', '_VARI', '_UMODE',
		'_HIDE', '_NSP', '_DMODE'
	],
	HOLES2: [
		'CPA', 'CPO', 'RAD', 'STA1', 'INDA', 'NUM', '_VARI', '_UMODE',
		'_HIDE', '_NSP', '_DMODE'
	],

	// --- Milling (manual 3.23.2) ---
	CYCLE60: [
		'_TEXT', '_RTP', '_RFP', '_SDIS', '_DP', '_DPR', '_PA', '_PO',
		'_STA', '_CP1', '_CP2', '_WID', '_DF', '_FFD', '_FFP1', '_VARI',
		'_CODEP', '_UMODE', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE61: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_PA', '_PO', '_LENG', '_WID',
		'_MID', '_MIDA', '_FALD', '_FFP1', '_VARI', '_LIM', '_DMODE',
		'_AMODE'
	],
	CYCLE70: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_DIATH', '_H1', '_FAL', '_PIT',
		'_NT', '_MID', '_FFR', '_TYPTH', '_PA', '_PO', '_NSP', '_VARI',
		'_PITA', '_PITM', '_PTAB', '_PTABA', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE72: [
		'_KNAME', '_RTP', '_RFP', '_SDIS', '_DP', '_MID', '_FAL', '_FALD',
		'_FFP1', '_FFD', '_VARI', '_RL', '_AS1', '_LP1', '_FF3', '_AS2',
		'_LP2', '_UMODE', '_FS', '_ZFS', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE76: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_DPR', '_LENG', '_WID', '_CRAD',
		'_PA', '_PO', '_STA', '_MID', '_FAL', '_FALD', '_FFP1', '_FFD',
		'_CDIR', '_VARI', '_AP1', '_AP2', '_FS', '_ZFS', '_GMODE',
		'_DMODE', '_AMODE'
	],
	CYCLE77: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_DPR', '_CDIAM', '_PA', '_PO',
		'_MID', '_FAL', '_FALD', '_FFP1', '_FFD', '_CDIR', '_VARI',
		'_AP1', '_FS', '_ZFS', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE79: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_NUM', '_SWL', '_PA', '_PO',
		'_STA', '_RC', '_AP1', '_MIDA', '_MID', '_FAL', '_FALD', '_FFP1',
		'_CDIR', '_VARI', '_FS', '_ZFS', '_GMODE', '_DMODE', '_AMODE'
	],
	CYCLE800: [
		'_FR', '_TC', '_ST', '_MODE', '_X0', '_Y0', '_Z0', '_A', '_B',
		'_C', '_X1', '_Y1', '_Z1', '_DIR', '_FR_I', '_DMODE'
	],
	CYCLE832: ['S_TOL', 'S_TOLM', 'S_OTOL'],
	CYCLE899: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_LENG', '_WID', '_PA', '_PO',
		'_STA', '_MID', '_MIDA', '_FAL', '_FALD', '_FFP1', '_CDIR',
		'_VARI', '_GMODE', '_DMODE', '_AMODE', '_UMODE', '_FS', '_ZFS'
	],
	POCKET3: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_LENG', '_WID', '_CRAD', '_PA',
		'_PO', '_STA', '_MID', '_FAL', '_FALD', '_FFP1', '_FFD', '_CDIR',
		'_VARI', '_MIDA', '_AP1', '_AP2', '_AD', '_RAD1', '_DP1',
		'_UMODE', '_FS', '_ZFS', '_GMODE', '_DMODE', '_AMODE'
	],
	POCKET4: [
		'_RTP', '_RFP', '_SDIS', '_DP', '_CDIAM', '_PA', '_PO', '_MID',
		'_FAL', '_FALD', '_FFP1', '_FFD', '_CDIR', '_VARI', '_MIDA',
		'_AP1', '_AD', '_RAD1', '_DP1', '_UMODE', '_FS', '_ZFS',
		'_GMODE', '_DMODE', '_AMODE'
	],
	SLOT1: [
		'RTP', 'RFP', 'SDIS', '_DP', '_DPR', 'NUM', 'LENG', 'WID',
		'_CPA', '_CPO', 'RAD', 'STA1', 'INDA', 'FFD', 'FFP1', '_MID',
		'CDIR', '_FAL', 'VARI', '_MIDF', 'FFP2', 'SSF', '_FALD', '_STA2',
		'_DP1', '_UMODE', '_FS', '_ZFS', '_GMODE', '_DMODE', '_AMODE'
	],
	SLOT2: [
		'RTP', 'RFP', 'SDIS', '_DP', '_DPR', 'NUM', 'AFSL', 'WID',
		'_CPA', '_CPO', 'RAD', 'STA1', 'INDA', 'FFD', 'FFP1', '_MID',
		'CDIR', '_FAL', 'VARI', '_MIDF', 'FFP2', 'SSF', '_FFCP',
		'_UMODE', '_FS', '_ZFS', '_GMODE', '_DMODE', '_AMODE'
	],
	LONGHOLE: [
		'RTP', 'RFP', 'SDIS', '_DP', '_DPR', 'NUM', 'LENG', '_CPA',
		'_CPO', 'RAD', 'STA1', 'INDA', 'FFD', 'FFP1', 'MID', '_VARI',
		'_UMODE', '_GMODE', '_DMODE', '_AMODE'
	],

	// --- Turning (manual 3.23.3) ---
	CYCLE62: ['_KNAME', '_TYPE', '_LAB1', '_LAB2'],
	CYCLE63: [
		'_PRG', '_VARI', '_RP', '_Z0', '_SC', '_Z1', '_F', '_FZ', '_DXY',
		'_DZ', '_UXY', '_UZ', '_CDIR', '_XS', '_YS', '_ER', '_EP', '_EW',
		'_FS', '_ZFS', '_TR', '_DR', '_UMODE', '_GMODE', '_DMODE',
		'_AMODE'
	],
	CYCLE64: [
		'_PRG', '_VARI', '_RP', '_Z0', '_SC', '_Z1', '_F', '_DXY',
		'_UXY', '_UZ', '_CDIR', '_TR', '_DR', '_UMODE', '_GMODE',
		'_DMODE', '_AMODE'
	],
	CYCLE92: [
		'_SPD', '_SPL', '_DIAG1', '_DIAG2', '_RC', '_SDIS', '_SV1',
		'_SV2', '_SDAC', '_FF1', '_FF2', '_SS2', '_DIAGM', '_VARI',
		'_DN', '_DMODE', '_AMODE'
	],
	CYCLE95: [
		'NPP', 'MID', 'FALZ', 'FALX', 'FAL', 'FF1', 'FF2', 'FF3',
		'_VARI', 'DT', 'DAM', '_VRT', '_GMODE', '_DMODE'
	],
	CYCLE98: [
		'_PO1', '_DM1', '_PO2', '_DM2', '_PO3', '_DM3', '_PO4', '_DM4',
		'APP', 'ROP', 'TDEP', 'FAL', '_IANG', 'NSP', 'NRC', 'NID',
		'_PP1', '_PP2', '_PP3', '_VARI', '_NUMTH', '_VRT', '_MID',
		'_GDEP', '_IFLANK', '_PITA', '_PITM1', '_PITM2', '_PITM3',
		'_DMODE', '_AMODE'
	],
	CYCLE99: [
		'_SPL', '_SPD', '_FPL', '_FPD', '_APP', '_ROP', '_TDEP', '_FAL',
		'_IANG', '_NSP', '_NRC', '_NID', '_PIT', '_VARI', '_NUMTH',
		'_SDIS', '_MID', '_GDEP', '_PIT1', '_FDEP', '_GST', '_GUD',
		'_IFLANK', '_PITA', '_PITM', '_PTAB', '_PTABA', '_DMODE',
		'_AMODE', '_S_XRS'
	],
	CYCLE930: [
		'_SPD', '_SPL', '_WIDG', '_WIDG2', '_DIAG', '_DIAG2', '_STA',
		'_ANG1', '_ANG2', '_RCO1', '_RCI1', '_RCI2', '_RCO2', '_FAL',
		'_IDEP1', '_SDIS', '_VARI', '_DN', '_NUM', '_DBH', '_FF1',
		'_NR', '_FALX', '_FALZ', '_DMODE', '_AMODE'
	],
	CYCLE940: [
		'_SPD', '_SPL', '_FORM', '_LAGE', '_SDIS', '_FFP', '_VARI',
		'_EPD', '_EPL', '_R1', '_R2', '_STA', '_VRT', '_MID', '_FAL',
		'_FALX', '_FALZ', '_PITI', '_PTAB', '_PTABA', '_DMODE', '_AMODE'
	],
	CYCLE951: [
		'_SPD', '_SPL', '_EPD', '_EPL', '_ZPD', '_ZPL', '_LAGE', '_MID',
		'_FALX', '_FALZ', '_VARI', '_RF1', '_RF2', '_RF3', '_SDIS',
		'_FF1', '_NR', '_DMODE', '_AMODE'
	],
	CYCLE952: [
		'_PRG', '_CON', '_CONR', '_VARI', '_F', '_FR', '_RP', '_D',
		'_DX', '_DZ', '_UX', '_UZ', '_U', '_U1', '_BL', '_XD', '_ZD',
		'_XA', '_ZA', '_XB', '_ZB', '_XDA', '_XDB', '_N', '_DP', '_DI',
		'_SC', '_DN', '_GMODE', '_DMODE', '_AMODE', '_PK', '_DCH', '_FS'
	],

	// --- Grinding (manual 3.23.4) ---
	CYCLE435: [
		'_T', '_DD', 'S_TA', 'S_DA', 'S_AD', 'S_AL', 'S_PVD', 'S_PVL',
		'S_PD', 'S_PL', '_AMODE'
	],
	CYCLE495: [
		'_T', '_DD', '_SC', '_F', '_VARI', '_D', '_DX', '_DZ', 'S_PA',
		'S_N', '_DMODE', '_AMODE', 'S_FW', 'S_HW'
	],
	CYCLE4071: ['S_A', 'S_B', 'S_W', 'S_U', 'S_I', 'S_K', 'S_H', 'S_A1', 'S_A2'],
	CYCLE4072: [
		'S_GAUGE', 'S_A', 'S_B', 'S_W', 'S_U', 'S_I', 'S_K', 'S_H',
		'S_A1', 'S_A2'
	],
	CYCLE4073: ['S_A', 'S_B', 'S_W', 'S_U', 'S_K', 'S_H', 'S_A1', 'S_A2'],
	CYCLE4074: [
		'S_GAUGE', 'S_A', 'S_B', 'S_W', 'S_U', 'S_K', 'S_H', 'S_A1',
		'S_A2'
	],
	CYCLE4075: ['S_I', 'S_J', 'S_K', 'S_A', 'S_R', 'S_F', 'S_P', 'S_A1', 'S_A2'],
	CYCLE4077: [
		'S_GAUGE', 'S_I', 'S_J', 'S_K', 'S_A', 'S_R', 'S_F', 'S_P',
		'S_A1', 'S_A2'
	],
	CYCLE4078: ['S_I', 'S_J', 'S_K', 'S_A', 'S_F', 'S_P', 'S_A1', 'S_A2'],
	CYCLE4079: ['S_I', 'S_J', 'S_K', 'S_A', 'S_R', 'S_F', 'S_P', 'S_A1', 'S_A2']
};

module.exports = { CYCLES };
