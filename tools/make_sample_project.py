"""Generate `examples/SampleGame`: a tiny, fake Unity project.

It exists for two reasons: the integration tests and the README screenshots
need *a* Unity project, and nobody should have to point either at a real one
(which would leak whatever the developer happens to be working on).

Run from the repo root:  python tools/make_sample_project.py
"""
from __future__ import annotations

import json
import os

ROOT = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "examples", "SampleGame"
)

UNITY_VERSION = "2022.3.62f3c1"


def write(rel: str, text: str) -> None:
    path = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def cls(ns: str, name: str, doc: str, members: str, base: str = "", extra: str = "") -> str:
    base_clause = f" : {base}" if base else ""
    return f"""using System;
using UnityEngine;

namespace {ns}
{{
    /// <summary>
    /// {doc}
    /// </summary>
    public class {name}{base_clause}
    {{
{members}{extra}    }}
}}
"""


# --------------------------------------------------------------------- core --
write(
    "ProjectSettings/ProjectVersion.txt",
    f"m_EditorVersion: {UNITY_VERSION}\n"
    f"m_EditorVersionWithRevision: {UNITY_VERSION} (9a3c1d0e5f2b)\n",
)
write(
    "ProjectSettings/SceneTemplateSettings.json",
    json.dumps({"m_TemplateDependencies": [], "m_DefaultSceneTemplate": None}, indent=2) + "\n",
)
write(
    "Packages/manifest.json",
    json.dumps(
        {
            "dependencies": {
                "com.unity.textmeshpro": "3.0.6",
                "com.unity.ugui": "1.0.0",
                "com.unity.modules.physics": "1.0.0",
            }
        },
        indent=2,
    )
    + "\n",
)

# ---------------------------------------------------------------- gameplay --
GAMEPLAY = [
    (
        "Core",
        "GameBootstrap",
        "Entry point: builds the service table, then starts the first wave.",
        """        public const int MaxPlayers = 4;

        private readonly ServiceLocator _services;

        public GameBootstrap(ServiceLocator services)
        {
            _services = services;
        }

        /// <summary>Runs once before the first frame.</summary>
        public void Start()
        {
            _services.Register(new EventBus());
            _services.Register(new TimerService());
            _services.Register(new SaveSystem());
        }

        public void Shutdown()
        {
            _services.Clear();
        }
""",
    ),
    (
        "Core",
        "ServiceLocator",
        "A tiny service table; no DI container, no reflection.",
        """        private readonly Dictionary<Type, object> _map = new Dictionary<Type, object>();

        public void Register<T>(T service) where T : class
        {
            _map[typeof(T)] = service;
        }

        public T Resolve<T>() where T : class
        {
            return _map.TryGetValue(typeof(T), out var found) ? found as T : null;
        }

        public void Clear()
        {
            _map.Clear();
        }
""",
    ),
    (
        "Core",
        "EventBus",
        "Publish/subscribe used by gameplay code instead of direct references.",
        """        private readonly Dictionary<Type, Action<object>> _handlers =
            new Dictionary<Type, Action<object>>();

        public void Subscribe<T>(Action<T> handler)
        {
            var key = typeof(T);
            _handlers[key] = _handlers.TryGetValue(key, out var existing)
                ? existing + (obj => handler((T)obj))
                : obj => handler((T)obj);
        }

        public void Publish<T>(T payload)
        {
            if (_handlers.TryGetValue(typeof(T), out var handler))
            {
                handler(payload);
            }
        }
""",
    ),
    (
        "Core",
        "TimerService",
        "Frame-driven timers and delays.",
        """        private readonly List<Timer> _timers = new List<Timer>();

        public Timer After(float seconds, Action callback)
        {
            var timer = new Timer(seconds, callback);
            _timers.Add(timer);
            return timer;
        }

        public void Tick(float deltaTime)
        {
            for (var i = _timers.Count - 1; i >= 0; i--)
            {
                if (_timers[i].Tick(deltaTime))
                {
                    _timers.RemoveAt(i);
                }
            }
        }
""",
    ),
    (
        "Core",
        "ObjectPool",
        "Recycles instances so spawning does not allocate during a wave.",
        """        private readonly Stack<GameObject> _idle = new Stack<GameObject>();
        private readonly GameObject _prefab;

        public ObjectPool(GameObject prefab, int preload = 8)
        {
            _prefab = prefab;
            for (var i = 0; i < preload; i++)
            {
                var clone = UnityEngine.Object.Instantiate(prefab);
                clone.SetActive(false);
                _idle.Push(clone);
            }
        }

        public GameObject Rent()
        {
            var item = _idle.Count > 0 ? _idle.Pop() : UnityEngine.Object.Instantiate(_prefab);
            item.SetActive(true);
            return item;
        }

        public void Return(GameObject item)
        {
            item.SetActive(false);
            _idle.Push(item);
        }
""",
    ),
    (
        "Combat",
        "Health",
        "Hit points with an event other systems listen to.",
        """        public float Max { get; private set; } = 100f;
        public float Current { get; private set; } = 100f;
        public bool IsDead => Current <= 0f;

        public event Action<float> Changed;

        public void Reset(float max)
        {
            Max = max;
            Current = max;
            Changed?.Invoke(Current);
        }

        public void Apply(float amount)
        {
            var before = Current;
            Current = Mathf.Clamp(Current + amount, 0f, Max);
            if (!Mathf.Approximately(before, Current))
            {
                Changed?.Invoke(Current);
            }
        }
""",
    ),
    (
        "Combat",
        "DamageCalculator",
        "Turns an attack into a final number; the only place armour is applied.",
        """        public float ArmourConstant = 100f;

        /// <summary>Reduces incoming damage by a saturating armour curve.</summary>
        public float Mitigate(float raw, float armour)
        {
            var factor = ArmourConstant / (ArmourConstant + Mathf.Max(0f, armour));
            return Mathf.Max(0f, raw) * factor;
        }

        public float Critical(float raw, float multiplier)
        {
            return raw * Mathf.Max(1f, multiplier);
        }
""",
    ),
    (
        "Combat",
        "AttackResult",
        "What one hit produced; readonly so listeners cannot rewrite history.",
        """        public float Damage { get; }
        public bool WasCritical { get; }
        public Health Target { get; }

        public AttackResult(float damage, bool wasCritical, Health target)
        {
            Damage = damage;
            WasCritical = wasCritical;
            Target = target;
        }
""",
    ),
    (
        "Combat",
        "CombatSystem",
        "Applies damage through DamageCalculator and announces each hit.",
        """        private readonly DamageCalculator _calculator;
        private readonly EventBus _bus;

        public CombatSystem(DamageCalculator calculator, EventBus bus)
        {
            _calculator = calculator;
            _bus = bus;
        }

        public AttackResult Strike(Health target, float raw, float armour, float critical)
        {
            var damage = _calculator.Mitigate(raw, armour);
            var isCritical = critical > 1.5f;
            if (isCritical)
            {
                damage = _calculator.Critical(damage, critical);
            }

            target.Apply(-damage);
            var result = new AttackResult(damage, isCritical, target);
            _bus.Publish(result);
            return result;
        }
""",
    ),
    (
        "World",
        "WaveSpawner",
        "Spawns waves from a pool and reports when one is cleared.",
        """        public int WaveIndex { get; private set; }
        public int AliveCount => _alive;

        private readonly ObjectPool _pool;
        private int _alive;

        public WaveSpawner(ObjectPool pool)
        {
            _pool = pool;
        }

        public void Spawn(int count)
        {
            WaveIndex++;
            for (var i = 0; i < count; i++)
            {
                _pool.Rent();
                _alive++;
            }
        }

        public void OnKilled()
        {
            _alive = Mathf.Max(0, _alive - 1);
        }
""",
    ),
    (
        "World",
        "LootTable",
        "Weighted rolls; no System.Random so runs stay reproducible.",
        """        private readonly List<LootEntry> _entries = new List<LootEntry>();

        public void Add(string itemId, int weight)
        {
            _entries.Add(new LootEntry { ItemId = itemId, Weight = weight });
        }

        public string Roll(int seed)
        {
            var total = 0;
            foreach (var entry in _entries)
            {
                total += entry.Weight;
            }

            var pick = Mathf.Abs(seed) % Mathf.Max(1, total);
            foreach (var entry in _entries)
            {
                if (pick < entry.Weight)
                {
                    return entry.ItemId;
                }

                pick -= entry.Weight;
            }

            return null;
        }
""",
    ),
    (
        "UI",
        "HealthBar",
        "Binds a Health to a fill image and a label.",
        """        private Health _health;
        private float _shown = 1f;

        public void Bind(Health health)
        {
            if (_health != null)
            {
                _health.Changed -= OnChanged;
            }

            _health = health;
            if (_health != null)
            {
                _health.Changed += OnChanged;
                OnChanged(_health.Current);
            }
        }

        private void OnChanged(float current)
        {
            _shown = _health != null && _health.Max > 0f ? current / _health.Max : 0f;
        }

        public float Shown => _shown;
""",
    ),
    (
        "UI",
        "InventoryPanel",
        "A grid of slots; the model lives in SaveData.",
        """        private readonly List<string> _slots = new List<string>();

        public int Capacity = 24;

        public bool TryAdd(string itemId)
        {
            if (_slots.Count >= Capacity)
            {
                return false;
            }

            _slots.Add(itemId);
            return true;
        }

        public bool TryRemove(string itemId)
        {
            return _slots.Remove(itemId);
        }

        public IReadOnlyList<string> Slots => _slots;
""",
    ),
    (
        "UI",
        "TooltipView",
        "Shows a name and a one-line description near the pointer.",
        """        public string Title { get; private set; } = string.Empty;
        public string Body { get; private set; } = string.Empty;
        public bool Visible { get; private set; }

        public void Show(string title, string body)
        {
            Title = title;
            Body = body;
            Visible = true;
        }

        public void Hide()
        {
            Visible = false;
        }
""",
    ),
    (
        "Save",
        "SaveData",
        "Serialisable snapshot of one run.",
        """        public int Slot;
        public int Wave;
        public float PlayTime;
        public List<string> Inventory = new List<string>();

        public bool IsEmpty => Wave == 0 && PlayTime <= 0f;
""",
    ),
    (
        "Save",
        "SaveSystem",
        "Writes JSON next to the player prefs folder.",
        """        public string Directory { get; set; } = "saves";

        public string PathFor(int slot)
        {
            return System.IO.Path.Combine(Directory, $"slot{slot}.json");
        }

        public string Serialize(SaveData data)
        {
            return JsonUtility.ToJson(data, true);
        }

        public SaveData Deserialize(string json)
        {
            return JsonUtility.FromJson<SaveData>(json);
        }

        public void Save(SaveData data)
        {
            var path = PathFor(data.Slot);
            System.IO.File.WriteAllText(path, Serialize(data));
        }
""",
    ),
    (
        "Input",
        "InputRouter",
        "Maps raw input to intent; nothing else reads Input directly.",
        """        public event Action<Vector2> Moved;
        public event Action<int> AbilityPressed;

        public void Tick()
        {
            var axis = new Vector2(Input.GetAxisRaw("Horizontal"), Input.GetAxisRaw("Vertical"));
            if (axis.sqrMagnitude > 0.01f)
            {
                Moved?.Invoke(axis.normalized);
            }

            for (var slot = 0; slot < 4; slot++)
            {
                if (Input.GetKeyDown(KeyCode.Alpha1 + slot))
                {
                    AbilityPressed?.Invoke(slot);
                }
            }
        }
""",
    ),
    (
        "Audio",
        "AudioBus",
        "One mixer per bus, so volume settings live in one place.",
        """        public float Master { get; private set; } = 1f;
        public float Music { get; private set; } = 0.7f;
        public float Sfx { get; private set; } = 1f;

        public void SetMaster(float value)
        {
            Master = Mathf.Clamp01(value);
        }

        public float GainFor(bool isMusic)
        {
            return Master * (isMusic ? Music : Sfx);
        }
""",
    ),
]

for folder, name, doc, members in GAMEPLAY:
    write(
        f"Assets/Scripts/{folder}/{name}.cs",
        cls(f"SampleGame.{folder}", name, doc, members),
    )

# A second file per area, so "find references" has somewhere to point.
EXTRA = [
    ("Combat", "CombatRules", "Tuning knobs shared by combat code.", """        public const float MinDamage = 0.5f;
        public const float CriticalThreshold = 1.5f;

        public static bool IsCritical(float multiplier)
        {
            return multiplier > CriticalThreshold;
        }

        public static float Clamp(float damage)
        {
            return Mathf.Max(MinDamage, damage);
        }
"""),
    ("World", "LootEntry", "One row of a LootTable.", """        public string ItemId;
        public int Weight = 1;
"""),
    ("Core", "Timer", "A single delayed callback.", """        private float _remaining;
        private readonly Action _callback;

        public Timer(float seconds, Action callback)
        {
            _remaining = seconds;
            _callback = callback;
        }

        public bool Tick(float deltaTime)
        {
            _remaining -= deltaTime;
            if (_remaining > 0f)
            {
                return false;
            }

            _callback?.Invoke();
            return true;
        }
"""),
    ("UI", "HudRoot", "Owns the bars and the tooltip; nothing else shows them.", """        public HealthBar PlayerBar;
        public HealthBar TargetBar;
        public TooltipView Tooltip;

        public void BindPlayer(Health health)
        {
            if (PlayerBar != null)
            {
                PlayerBar.Bind(health);
            }
        }

        public void ShowTip(string title, string body)
        {
            Tooltip?.Show(title, body);
        }
"""),
    ("Combat", "EnemyController", "Drives one enemy: health, path, death.", """        private readonly Health _health;
        private readonly CombatSystem _combat;

        public EnemyController(Health health, CombatSystem combat)
        {
            _health = health;
            _combat = combat;
        }

        public Health Health => _health;

        public void TakeHit(float raw, float armour, float critical)
        {
            _combat.Strike(_health, raw, armour, critical);
        }
"""),
]

for folder, name, doc, members in EXTRA:
    write(
        f"Assets/Scripts/{folder}/{name}.cs",
        cls(f"SampleGame.{folder}", name, doc, members),
    )

# Unity-style MonoBehaviour that the F12-to-API-page screenshot uses.
write(
    "Assets/Scripts/UI/HealthBarView.cs",
    """using UnityEngine;
using UnityEngine.UI;

namespace SampleGame.UI
{
    /// <summary>
    /// Thin Unity glue: mirrors a <see cref="HealthBar"/> onto a fill image.
    /// </summary>
    public class HealthBarView : MonoBehaviour
    {
        [SerializeField] private Image fill;
        [SerializeField] private Text label;

        private HealthBar _model;

        private void Awake()
        {
            _model = new HealthBar();
        }

        private void Update()
        {
            if (_model == null)
            {
                return;
            }

            if (fill != null)
            {
                fill.fillAmount = _model.Shown;
            }

            if (label != null)
            {
                label.text = Mathf.RoundToInt(_model.Shown * 100f) + "%";
            }
        }
    }
}
""",
)

# ----------------------------------------------------------------- non-code --
write(
    "Assets/Shaders/UnlitTint.shader",
    """Shader "SampleGame/UnlitTint"
{
    Properties
    {
        _MainTex ("Texture", 2D) = "white" {}
        _Tint ("Tint", Color) = (1, 1, 1, 1)
    }

    SubShader
    {
        Tags { "RenderType" = "Opaque" }
        LOD 100

        Pass
        {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"

            struct appdata { float4 vertex : POSITION; float2 uv : TEXCOORD0; };
            struct v2f { float2 uv : TEXCOORD0; float4 vertex : SV_POSITION; };

            sampler2D _MainTex;
            fixed4 _Tint;

            v2f vert (appdata v)
            {
                v2f o;
                o.vertex = UnityObjectToClipPos(v.vertex);
                o.uv = v.uv;
                return o;
            }

            fixed4 frag (v2f i) : SV_Target
            {
                return tex2D(_MainTex, i.uv) * _Tint;
            }
            ENDCG
        }
    }
}
""",
)
write(
    "Assets/Data/items.json",
    json.dumps(
        {
            "items": [
                {"id": "potion.small", "name": "Small Potion", "stack": 20},
                {"id": "potion.large", "name": "Large Potion", "stack": 5},
                {"id": "ore.iron", "name": "Iron Ore", "stack": 99},
            ]
        },
        indent=2,
    )
    + "\n",
)
write(
    "Assets/Docs/architecture.md",
    """# SampleGame architecture

A deliberately tiny project used by MiniIDE's tests and screenshots.

- `Core/` — bootstrapping, service table, timers, pooling
- `Combat/` — health, damage maths, the one place armour is applied
- `World/` — wave spawning and weighted loot
- `UI/` — view models plus the Unity glue that draws them
- `Save/` — JSON snapshots
""",
)

print("wrote", ROOT)
