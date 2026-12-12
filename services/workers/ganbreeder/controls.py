"""Bounded, network-free Ganbreeder request validation."""
import math
import re


def validate_parameters(p):
    required={'model_id','width','height','image_count','truncation','latent','class_weights','operation','parent_ids'}
    if not isinstance(p, dict) or not required <= set(p) or set(p) - required - {'parent_weights'}:
        raise ValueError('Invalid Ganbreeder parameters')
    if p['model_id'] != 'ganbreeder' or any(type(p[k]) is not int or p[k] != n for k,n in [('width',256),('height',256),('image_count',1)]):
        raise ValueError('Invalid Ganbreeder output')
    if type(p['truncation']) not in (int,float) or p['truncation'] != .5:
        raise ValueError('Ganbreeder uses truncation 0.5')
    if not isinstance(p['latent'],list) or len(p['latent']) != 140 or any(type(x) not in (int,float) or not math.isfinite(x) or not -2 <= x <= 2 for x in p['latent']):
        raise ValueError('Invalid Ganbreeder latent')
    classes=p['class_weights']
    if not isinstance(classes,list) or not 1 <= len(classes) <= 64:
        raise ValueError('Invalid Ganbreeder classes')
    ids=set()
    for c in classes:
        if not isinstance(c,dict) or set(c) != {'class_id','weight'} or type(c['class_id']) is not int or not 0 <= c['class_id'] < 1000 or c['class_id'] in ids or type(c['weight']) not in (int,float) or not math.isfinite(c['weight']) or not 0 < c['weight'] <= 1:
            raise ValueError('Invalid Ganbreeder class weight')
        ids.add(c['class_id'])
    if abs(sum(c['weight'] for c in classes)-1) > .000001:
        raise ValueError('Ganbreeder class weights must sum to one')
    parents=p['parent_ids']
    if p['operation'] not in ('random','variation','mix','replay') or not isinstance(parents,list) or len(parents)>8 or any(not isinstance(x,str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}',x) for x in parents):
        raise ValueError('Invalid Ganbreeder parents')
    if (p['operation']=='mix' and len(parents)<2) or (p['operation'] in ('random','variation') and len(parents)!={'random':0,'variation':1}[p['operation']]):
        raise ValueError('Missing Ganbreeder parent')
    if 'parent_weights' in p:
        weights=p['parent_weights']
        if not isinstance(weights,list) or len(weights)!=len(parents) or any(type(w) not in (int,float) or not math.isfinite(w) or not 0<=w<=1 for w in weights) or (parents and abs(sum(weights)-1)>.000001):
            raise ValueError('Invalid Ganbreeder parent weights')
    return p
