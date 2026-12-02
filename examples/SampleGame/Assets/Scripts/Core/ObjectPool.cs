using System;
using UnityEngine;

namespace SampleGame.Core
{
    /// <summary>
    /// Recycles instances so spawning does not allocate during a wave.
    /// </summary>
    public class ObjectPool
    {
        private readonly Stack<GameObject> _idle = new Stack<GameObject>();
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
    }
}
