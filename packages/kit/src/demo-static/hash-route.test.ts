import { describe, expect, it } from 'vitest'
import { matchHashRoute } from './hash-route'

describe('matchHashRoute', () => {
    it('matches literal segments and reads params, decoded', () => {
        const match = matchHashRoute('tickets/:id', 'tickets/T%2F7')
        expect(match?.params).toEqual({ id: 'T/7' })
        expect(match?.search.toString()).toBe('')
        expect(matchHashRoute('org/activity', 'org/activity')?.params).toEqual({})
    })

    it('reads the query after `?` apart from the path', () => {
        const match = matchHashRoute('tickets/:id', 'tickets/7?tab=notes&page=2')
        expect(match?.params.id).toBe('7')
        expect(match?.search.get('tab')).toBe('notes')
        expect(match?.search.get('page')).toBe('2')
        expect(matchHashRoute('org/activity', 'org/activity?kind=x')?.search.get('kind')).toBe('x')
    })

    it('reads several params', () => {
        expect(matchHashRoute('teams/:team/people/:person', 'teams/a/people/b')?.params).toEqual({
            team: 'a',
            person: 'b',
        })
    })

    it('needs every segment to match, and the counts to agree', () => {
        expect(matchHashRoute('tickets/:id', 'tickets')).toBeNull()
        expect(matchHashRoute('tickets/:id', 'tickets/7/notes')).toBeNull()
        expect(matchHashRoute('tickets/:id', 'items/7')).toBeNull()
        expect(matchHashRoute('tickets/:id', 'tickets/')).toBeNull()
        expect(matchHashRoute('profile', '')).toBeNull()
    })

    it('matches nothing for a param that is not valid percent-encoding', () => {
        expect(matchHashRoute('tickets/:id', 'tickets/%E0%A4%A')).toBeNull()
    })
})
