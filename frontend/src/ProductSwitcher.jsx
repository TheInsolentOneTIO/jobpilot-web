import {useId, useRef, useState} from 'react'
import {ChevronDown} from 'lucide-react'
import './product-switcher.css'

export const productNames = {home: 'Job', ai: 'AI', lab: 'Lab'}

function ProductName({product}) {
  return <span className={`product-name product-${product}`}>
    <span className="product-star" aria-hidden="true">✦</span>
    <span>Prefora <span className="product-accent">{productNames[product]}</span></span>
  </span>
}

export default function ProductSwitcher({product}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef(null)
  const listId = useId()

  return <div className="product-switcher"
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        setOpen(false)
        trigger.current.focus()
      }
    }}>
    <button ref={trigger} type="button" className="product-trigger"
      aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}>
      <ProductName product={product}/>
      <ChevronDown aria-hidden="true"/>
    </button>
    <ul id={listId} className="product-options" hidden={!open} aria-label="Разделы Prefora">
      {Object.keys(productNames).map(key => <li key={key}>
        <a href={`#${key}`} aria-current={key === product ? 'page' : undefined}
          onClick={() => { setOpen(false); trigger.current.focus() }}>
          <ProductName product={key}/>
        </a>
      </li>)}
    </ul>
  </div>
}
