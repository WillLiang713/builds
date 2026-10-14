// Runs the actual defaults script against an isolated UCI substitute.
// No router, network services, Docker or firmware build are started.
// Run: node --test tests/f50-ipv6.test.cjs (POSIX shell or Git Bash required).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.argv[2] === '--uci') {
  const file = process.env.F50_TEST_STATE;
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  const args = process.argv.slice(3).filter(arg => arg !== '-q');
  const values = state.values;
  const resolve = key => key.replace(/^(\w+)\.@(\w+)\[(\d+)\]/, (_, pkg, type, index) => {
    const sections = Object.keys(values).filter(k => k.startsWith(`${pkg}.`) &&
      k.split('.').length === 2 && values[k] === type);
    return sections[Number(index)] || `${pkg}.__missing`;
  });
  const run = (command, arg) => {
    if (state.fail === `${command} ${arg}`) return 1;
    const equals = arg?.indexOf('=') ?? -1;
    const key = resolve(equals < 0 ? arg : arg.slice(0, equals));
    let value = equals < 0 ? undefined : arg.slice(equals + 1);
    if (value?.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    if (command === 'get') {
      if (!(key in values)) return 1;
      process.stdout.write(`${Array.isArray(values[key]) ? values[key].join(' ') : values[key]}\n`);
    } else if (command === 'show') {
      for (const [k, v] of Object.entries(values)) {
        if (k.startsWith(`${arg}.`)) process.stdout.write(`${k}='${[].concat(v).join("' '")}'\n`);
      }
    } else if (command === 'set') {
      values[key] = value;
      state.writes++;
    } else if (command === 'add_list') {
      values[key] = key in values ? [].concat(values[key], value) : [value];
      state.writes++;
    } else if (command === 'delete') {
      if (!(key in values)) return 1;
      delete values[key];
      state.writes++;
    } else if (command === 'commit') {
      state.commits.push(arg);
    } else {
      throw new Error(`Unexpected UCI command: ${command}`);
    }
    return 0;
  };
  let status = 0;
  if (args[0] === 'batch') {
    for (const line of fs.readFileSync(0, 'utf8').trim().split(/\r?\n/)) {
      const match = line.trim().match(/^(\w+)\s+(.+)$/);
      status |= run(match[1], match[2]);
    }
  } else {
    status = run(args[0], args[1]);
  }
  fs.writeFileSync(file, JSON.stringify(state));
  process.exit(status);
}

const test = require('node:test');
const assert = require('node:assert/strict');
const script = path.resolve(__dirname, '../files/etc/uci-defaults/99_f50_ipv6');
const shell = process.env.F50_TEST_SHELL ||
  (process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'sh');
const bootstrap = `
uci() { "$F50_TEST_NODE" "$F50_TEST_FILE" --uci "$@"; }
logger() { :; }
hexdump() {
  [ "$F50_TEST_HEX" != fail ] || return 1
  printf '%s' "$F50_TEST_HEX"
}
. "$F50_TEST_SCRIPT"
`;
const base = () => ({
  'network.lan': 'interface',
  'network.lan.device': 'br-lan',
  'network.lan.ipaddr': '192.168.6.1',
  'network.wan': 'interface',
  'network.wan.device': 'eth0',
  'network.globals': 'globals',
  'network.globals.ula_prefix': 'fd12:3456:789a::/48',
  'dhcp.lan': 'dhcp',
  'dhcp.lan.start': '100',
  'firewall.lan': 'zone',
  'firewall.lan.name': 'lan',
  'firewall.lan.network': ['lan'],
  'firewall.wan': 'zone',
  'firewall.wan.name': 'wan',
  'firewall.wan.network': ['wan', 'wan6'],
  'firewall.wan.input': 'REJECT',
  'firewall.wan.masq': '1',
  'firewall.forward': 'forwarding',
  'firewall.forward.src': 'lan',
  'firewall.forward.dest': 'wan',
});

function fixture(values = base(), fail) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f50-ipv6-test-'));
  const file = path.join(dir, 'uci.json');
  fs.writeFileSync(file, JSON.stringify({ values, writes: 0, commits: [], fail }));
  return {
    run(hex = 'aabbccddee', scriptFile = script) {
      const result = spawnSync(shell, ['-c', bootstrap], {
        encoding: 'utf8',
        env: { ...process.env, F50_TEST_NODE: process.execPath.replaceAll('\\', '/'),
          F50_TEST_FILE: __filename.replaceAll('\\', '/'), F50_TEST_STATE: file,
          F50_TEST_SCRIPT: scriptFile.replaceAll('\\', '/'), F50_TEST_HEX: hex },
      });
      assert.ifError(result.error);
      assert.equal(result.stderr, '', 'Script must not emit shell/UCI errors');
      return { status: result.status, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    },
    update(fn) {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      fn(state.values);
      fs.writeFileSync(file, JSON.stringify(state));
    },
    dir,
    close() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

test('fresh install keeps IPv4, local IPv6 and a usable gateway; scopes NAT to USB', () => {
  const f = fixture();
  try {
    const { status, values: v, commits } = f.run();
    assert.equal(status, 0);
    assert.equal(v['network.USB.device'], 'eth2');
    assert.equal(v['network.USB6.extendprefix'], '0');
    assert.equal(v['network.USB6.delegate'], '0');
    assert.equal(v['network.USB6.sourcefilter'], '0');
    assert.equal(v['network.USB6.reqprefix'], 'no');
    assert.equal(v['network.lan.ip6class'], undefined, 'Broadband PD must not be filtered out');
    assert.equal(v['network.globals.ula_prefix'], 'fd12:3456:789a::/48');
    assert.equal(v['dhcp.lan.ra_default'], '1');
    assert.equal(v['dhcp.lan.ra_dns'], '1');
    assert.deepEqual(v['dhcp.lan.ra_flags'], ['none']);
    assert.equal(v['dhcp.lan.start'], '100');
    assert.equal(v['network.lan.ipaddr'], '192.168.6.1');
    assert.equal(v['firewall.wan.input'], 'REJECT');
    assert.equal(v['firewall.wan.masq'], '1');
    assert.equal(v['firewall.wan.masq6'], undefined);
    assert.equal(v['firewall.f50_nat6.family'], 'ipv6');
    assert.equal(v['firewall.f50_nat6.src'], 'wan');
    assert.equal(v['firewall.f50_nat6.device'], 'eth2');
    assert.equal(v['firewall.f50_nat6.src_ip'], v['network.globals.ula_prefix']);
    assert.equal(v['firewall.f50_nat6.target'], 'MASQUERADE');
    assert.deepEqual(v['firewall.wan.network'], ['wan', 'wan6', 'USB', 'USB6']);
    assert.equal(v['firewall.f50_ipv6_forward'], undefined);
    assert.deepEqual(commits, ['dhcp', 'firewall', 'network']);
  } finally { f.close(); }
});

test('upgrade removes shared-prefix relay settings without replacing USB IPv4 or ULA', () => {
  const v = { ...base(), 'network.USB': 'interface', 'network.USB.proto': 'static',
    'network.USB.ipaddr': '192.168.0.5', 'network.USB6': 'interface',
    'network.USB6.extendprefix': '1', 'network.lan.ip6class': ['USB6', 'wan6'],
    'dhcp.USB6': 'dhcp', 'dhcp.USB6.master': '1', 'dhcp.USB6.ndp': 'relay',
    'dhcp.USB6.ndproxy_routing': '1', 'dhcp.lan.ndp': 'relay',
    'dhcp.lan.master': '1', 'dhcp.lan.ndproxy_routing': '1',
    'dhcp.lan.ra_management': '1', 'dhcp.lan.ra_flags': ['managed-config', 'other-config'] };
  const f = fixture(v);
  try {
    const result = f.run();
    assert.equal(result.status, 0);
    assert.equal(result.values['network.USB.proto'], 'static');
    assert.equal(result.values['network.USB.ipaddr'], '192.168.0.5');
    assert.equal(result.values['dhcp.USB6.ndp'], 'disabled');
    assert.equal(result.values['dhcp.lan.ndp'], 'disabled');
    for (const key of ['dhcp.USB6.master', 'dhcp.USB6.ndproxy_routing',
      'dhcp.lan.master', 'dhcp.lan.ndproxy_routing', 'dhcp.lan.ra_management']) {
      assert.equal(result.values[key], undefined);
    }
    f.update(values => { values['dhcp.lan.ra_default'] = '2'; });
    const again = f.run();
    assert.equal(again.status, 0);
    assert.equal(again.writes, result.writes, 'Repeat application must not overwrite user edits');
    assert.deepEqual(again.commits, result.commits);
    assert.equal(again.values['dhcp.lan.ra_default'], '2');
  } finally { f.close(); }
});

for (const initial of ['auto', undefined]) {
  test(`resolves ${initial ?? 'missing'} ULA once and keeps it on retry`, () => {
    const v = base();
    if (initial) v['network.globals.ula_prefix'] = initial;
    else { delete v['network.globals.ula_prefix']; delete v['network.globals']; }
    const f = fixture(v);
    try {
      const result = f.run();
      assert.equal(result.status, 0);
      assert.equal(result.values['network.globals.ula_prefix'], 'fdaa:bbcc:ddee::/48');
      f.update(values => { delete values['network.USB6.f50_ipv6_defaults']; });
      const again = f.run('1122334455');
      assert.equal(again.status, 0);
      assert.equal(again.values['network.globals.ula_prefix'], 'fdaa:bbcc:ddee::/48');
      assert.equal(again.values['firewall.f50_nat6.src_ip'], 'fdaa:bbcc:ddee::/48');
      assert.deepEqual(again.values['firewall.wan.network'], result.values['firewall.wan.network']);
    } finally { f.close(); }
  });
}

for (const family of ['ipv4', 'disabled', 'missing']) {
  test(`adds IPv6 forwarding when existing forwarding is ${family}`, () => {
    const v = base();
    if (family === 'missing') {
      for (const key of Object.keys(v)) if (key.startsWith('firewall.forward')) delete v[key];
    } else if (family === 'disabled') v['firewall.forward.enabled'] = '0';
    else v['firewall.forward.family'] = family;
    const f = fixture(v);
    try {
      const result = f.run();
      assert.equal(result.status, 0);
      assert.equal(result.values['firewall.f50_ipv6_forward.family'], 'ipv6');
      assert.equal(result.values['firewall.f50_ipv6_forward.enabled'], '1');
    } finally { f.close(); }
  });
}

for (const location of ['network.wan.device', 'network.lan.device', 'network.bridge.ports']) {
  test(`does not take over an existing board port (${location})`, () => {
    const v = base();
    v[location] = location.endsWith('ports') ? ['eth1', 'eth2'] : 'eth2';
    const f = fixture(v);
    try { const result = f.run(); assert.equal(result.status, 0); assert.equal(result.writes, 0); }
    finally { f.close(); }
  });
}

test('missing WAN zone fails before writing configuration', () => {
  const v = base();
  delete v['firewall.wan'];
  const f = fixture(v);
  try { const result = f.run(); assert.equal(result.status, 1); assert.equal(result.writes, 0); }
  finally { f.close(); }
});

test('random generation failure leaves configuration untouched', () => {
  const v = base(); v['network.globals.ula_prefix'] = 'auto';
  const f = fixture(v);
  try { const result = f.run('fail'); assert.equal(result.status, 1); assert.equal(result.writes, 0); }
  finally { f.close(); }
});

test('failed firewall commit does not mark migration successful', () => {
  const f = fixture(base(), 'commit firewall');
  try {
    const result = f.run();
    assert.equal(result.status, 1);
    assert.equal(result.values['network.USB6.f50_ipv6_defaults'], undefined);
  } finally { f.close(); }
});

test('build-time interface substitutions also update NAT device and marker', () => {
  const f = fixture();
  try {
    const alternate = path.join(f.dir, 'defaults.sh');
    fs.writeFileSync(alternate, fs.readFileSync(script, 'utf8')
      .replace('USB_DEVICE="eth2"', 'USB_DEVICE="usb0"')
      .replace('USB_IPV4_IFACE="USB"', 'USB_IPV4_IFACE="mobile"')
      .replace('USB_IPV6_IFACE="USB6"', 'USB_IPV6_IFACE="mobile6"'));
    const result = f.run('aabbccddee', alternate);
    assert.equal(result.status, 0);
    assert.equal(result.values['network.mobile6.device'], 'usb0');
    assert.equal(result.values['firewall.f50_nat6.device'], 'usb0');
    assert.equal(result.values['network.mobile6.f50_ipv6_defaults'], 'pd-usb-v2');
    assert.deepEqual(result.values['firewall.wan.network'], ['wan', 'wan6', 'mobile', 'mobile6']);
  } finally { f.close(); }
});

test('nat6-v1 migration enables broadband PD without rewriting existing settings', () => {
  const v = { ...base(), 'network.USB6': 'interface',
    'network.USB6.f50_ipv6_defaults': 'nat6-v1',
    'network.USB6.delegate': '0', 'network.USB6.metric': '700',
    'network.lan.ip6class': ['local'], 'network.lan.ip6assign': '64',
    'dhcp.lan.ra_default': '2', 'dhcp.lan.dns': ['fd12:3456:789a::53'],
    'firewall.f50_nat6': 'nat', 'firewall.f50_nat6.device': 'eth2',
    'firewall.f50_nat6.src_ip': 'fd12:3456:789a::/48',
  };
  const f = fixture(v);
  try {
    const result = f.run();
    assert.equal(result.status, 0);
    const expected = { ...v };
    delete expected['network.lan.ip6class'];
    expected['network.USB6.f50_ipv6_defaults'] = 'pd-usb-v2';
    assert.deepEqual(result.values, expected);
    assert.deepEqual(result.commits, ['network']);
    const repeat = f.run();
    assert.equal(repeat.status, 0);
    assert.equal(repeat.writes, result.writes);
    assert.deepEqual(repeat.commits, result.commits);
  } finally { f.close(); }
});

for (const name of ['wan6', 'wan_6', 'fiber6']) {
  test(`native broadband ${name} remains eligible for LAN PD and is not NATed`, () => {
    const v = { ...base(), 'network.lan.ip6class': ['local'],
      [`network.${name}`]: 'interface', [`network.${name}.proto`]: 'dhcpv6',
      [`network.${name}.device`]: '@wan', [`network.${name}.reqprefix`]: 'auto',
      [`network.${name}.delegate`]: '1', [`network.${name}.sourcefilter`]: '1',
      [`network.${name}.metric`]: '10',
    };
    const f = fixture(v);
    try {
      const result = f.run();
      assert.equal(result.status, 0);
      assert.equal(result.values['network.lan.ip6class'], undefined);
      assert.equal(result.values['network.lan.ip6assign'], '64');
      assert.equal(result.values['network.USB6.delegate'], '0');
      for (const [key, value] of Object.entries(v)) {
        if (key === `network.${name}` || key.startsWith(`network.${name}.`)) {
          assert.deepEqual(result.values[key], value, 'Keep broadband PD and source routing intact');
        }
      }
      assert.equal(result.values['firewall.f50_nat6.src_ip'], 'fd12:3456:789a::/48');
      assert.equal(result.values['firewall.f50_nat6.device'], 'eth2');
      assert.equal(result.values['firewall.wan.masq6'], undefined);
    } finally { f.close(); }
  });
}

test('failed migration deletion leaves nat6-v1 marker for retry', () => {
  const v = { ...base(), 'network.USB6': 'interface',
    'network.USB6.f50_ipv6_defaults': 'nat6-v1', 'network.lan.ip6class': ['local'] };
  const f = fixture(v, 'delete network.lan.ip6class');
  try {
    const result = f.run();
    assert.equal(result.status, 1);
    assert.equal(result.values['network.USB6.f50_ipv6_defaults'], 'nat6-v1');
    assert.deepEqual(result.commits, []);
  } finally { f.close(); }
});

test('failed nat6-v1 migration commit restores its marker for retry', () => {
  const v = { ...base(), 'network.USB6': 'interface',
    'network.USB6.f50_ipv6_defaults': 'nat6-v1', 'network.lan.ip6class': ['local'] };
  const f = fixture(v, 'commit network');
  try {
    const result = f.run();
    assert.equal(result.status, 1);
    assert.equal(result.values['network.USB6.f50_ipv6_defaults'], 'nat6-v1');
    assert.deepEqual(result.commits, []);
  } finally { f.close(); }
});
