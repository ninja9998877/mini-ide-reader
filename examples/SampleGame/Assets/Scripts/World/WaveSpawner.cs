using System;
using UnityEngine;

namespace SampleGame.World
{
    /// <summary>
    /// Spawns waves from a pool and reports when one is cleared.
    /// </summary>
    public class WaveSpawner
    {
        public int WaveIndex { get; private set; }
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
    }
}
