using System;
using UnityEngine;

namespace SampleGame.Input
{
    /// <summary>
    /// Maps raw input to intent; nothing else reads Input directly.
    /// </summary>
    public class InputRouter
    {
        public event Action<Vector2> Moved;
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
    }
}
